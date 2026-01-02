import JSBI from 'jsbi';
import { type Address, encodePacked, isAddress, keccak256, parseUnits, type PublicClient } from 'viem';
import { UNI_TOKEN, UNISWAP_V2_FACTORY, USDC, WETH } from '../constants';
import { getERC20Contract, getUniV2PairContract, getUniV2RouterContract, getUniV3QuoterContract } from '../contracts';
import type { UniBurnerDB, V3PoolRow } from '../db/schema';

export interface PriceQuote {
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  amountOut: bigint;
  path: SwapHop[];
}

export interface SwapHop {
  tokenIn: Address;
  tokenOut: Address;
  v3Pool: V3PoolRow | null;
  v2Pool: Address | null;
}

export class PricingEngine {
  private client: PublicClient;
  private db: UniBurnerDB;

  constructor(client: PublicClient, db: UniBurnerDB) {
    this.client = client;
    this.db = db;
  }

  async updateSpotUNIValueForTokens(tokens: string[]) {
    const FIFTEEN_MINUTES_AGO = Date.now() - 15 * 60 * 1000;
    const allTokens = this.db.getAllTokensMap();

    const dedupedTokens = Array.from(new Set(tokens));
    console.log(`Updating spot UNI price for ${dedupedTokens.length} tokens`);
    const updatePriceStartTime = Date.now();
    await Promise.all(
      dedupedTokens.map(async (token) => {
        const tokenInfo = allTokens.get(token.toLowerCase());
        if (!tokenInfo) {
          return;
        }

        if (tokenInfo.is_lp_token) {
          if (!tokenInfo.token0 || !tokenInfo.token1) return;
          if (!tokenInfo.amount0 || !tokenInfo.amount1) return;

          const tokenInfo0 = allTokens.get(tokenInfo.token0);
          const tokenInfo1 = allTokens.get(tokenInfo.token1);
          if (!tokenInfo0 || !tokenInfo1) return;

          let amount0 = 0n;
          let amount1 = 0n;
          try {
            amount0 = parseUnits("100", tokenInfo0.decimals);
            amount1 = parseUnits("100", tokenInfo1.decimals);
          } catch (error) {
            return;
          }

          const existingQuote0 = this.db.getTokenSpotPrice(tokenInfo.token0 as Address);
          const existingQuote1 = this.db.getTokenSpotPrice(tokenInfo.token1 as Address);
          const promises = [];
          if (!existingQuote0 || existingQuote0.last_updated < FIFTEEN_MINUTES_AGO) {
            promises.push(this.getSpotUNIValue(tokenInfo.token0, amount0)
              .then((uniPerUnit) => this.db.upsertTokenSpotPrice(tokenInfo.token0 as Address, uniPerUnit.toString())))
          }
          if (!existingQuote1 || existingQuote1.last_updated < FIFTEEN_MINUTES_AGO) {
            promises.push(this.getSpotUNIValue(tokenInfo.token1, amount1)
              .then((uniPerUnit) => this.db.upsertTokenSpotPrice(tokenInfo.token1 as Address, uniPerUnit.toString())))
          }
          await Promise.all(promises);

        } else {
          let amount = 0n;
          try {
            amount = parseUnits("100", tokenInfo.decimals);
          } catch (error) {
            return;
          }
          const existingQuote = this.db.getTokenSpotPrice(tokenInfo.address as Address);
          if (!existingQuote || existingQuote.last_updated < FIFTEEN_MINUTES_AGO) {
            const uniPerUnit = await this.getSpotUNIValue(tokenInfo.address, amount);
            this.db.upsertTokenSpotPrice(tokenInfo.address as Address, uniPerUnit.toString());
          }
        }
      })
    )
    console.log(`Updated spot UNI price for ${dedupedTokens.length} tokens in ${Date.now() - updatePriceStartTime}ms`);
  }

  async updateSpotUNIValueForPools(pools: string[]) {
    const allPools = this.db.getAllV3PoolsMap();

    const allAffectedTokens = new Set<string>();
    for (const pool of pools) {
      const v3Pool = allPools.get(pool);
      if (!v3Pool) continue;

      allAffectedTokens.add(v3Pool.token0);
      allAffectedTokens.add(v3Pool.token1);
    }

    await this.updateSpotUNIValueForTokens(Array.from(allAffectedTokens));
  }


  /**
   * Gets the spot price of a token in UNI by simulating a swap of `amount` `token` to UNI
   * @param token The token to price in UNI
   * @param amount The amount of token to swap simulating to get the spot price
   * @returns JSBI.BigInt wrapped spot value
   */
  async getSpotUNIValue(token: string, amount: bigint) {
    if (!isAddress(token)) {
      throw new Error('Invalid token address');
    }

    if (token.toLowerCase() === UNI_TOKEN.toLowerCase()) {
      return JSBI.BigInt(parseUnits("1", 18).toString())
    }

    const quote = await this.getBestQuote(token, UNI_TOKEN, amount);
    if (!quote?.amountOut) {
      return JSBI.BigInt(0)
    }

    // return quote.amountOut.toString();
    return JSBI.divide(
      JSBI.BigInt(quote.amountOut.toString()),
      JSBI.BigInt(100)
    )

    // const uniPerUnit = JSBI.divide(
    //   JSBI.BigInt(quote.amountOut.toString()),
    //   JSBI.BigInt(quote.amountIn.toString())
    // );
    // return uniPerUnit;
  }

  /**
   * Get UNI value for a token amount using Uniswap spot prices
   */
  async getUNIValue(token: Address, amount: bigint): Promise<bigint> {
    // If it's already UNI, return amount
    if (token.toLowerCase() === UNI_TOKEN.toLowerCase()) {
      return amount;
    }

    // Try to find best route to UNI
    const quote = await this.getBestQuote(token, UNI_TOKEN as Address, amount);

    return quote?.amountOut || 0n;
  }

  /**
   * Get UNI value for LP token by calculating underlying token values
   */
  async getLPTokenUNIValue(lpToken: Address, lpAmount: bigint): Promise<bigint> {
    const tokenInfo = this.db.getToken(lpToken);

    if (!tokenInfo || !tokenInfo.is_lp_token || !tokenInfo.token0 || !tokenInfo.token1) {
      throw new Error(`${lpToken} is not a known LP token`);
    }

    // Get total supply and reserves
    const lpContract = getERC20Contract(lpToken, this.client);
    const token0Contract = getERC20Contract(tokenInfo.token0 as Address, this.client);
    const token1Contract = getERC20Contract(tokenInfo.token1 as Address, this.client);

    const [totalSupply, reserve0, reserve1] = await Promise.all([
      lpContract.read.totalSupply(),
      token0Contract.read.balanceOf([lpToken]),
      token1Contract.read.balanceOf([lpToken]),
    ]);

    // Calculate underlying amounts
    const amount0 = (lpAmount * (reserve0 as bigint)) / (totalSupply as bigint);
    const amount1 = (lpAmount * (reserve1 as bigint)) / (totalSupply as bigint);

    // Get UNI value for each underlying token
    const [value0, value1] = await Promise.all([
      this.getUNIValue(tokenInfo.token0 as Address, amount0),
      this.getUNIValue(tokenInfo.token1 as Address, amount1),
    ]);

    return value0 + value1;
  }

  /**
   * Find best quote for swapping tokenIn to tokenOut
   */
  async getBestQuote(
    tokenIn: Address,
    tokenOut: Address,
    amountIn: bigint
  ): Promise<PriceQuote | null> {

    const _quotes = await Promise.all([
      this.getDirectV2Quote(tokenIn, tokenOut, amountIn),
      this.getMultihopV2Quote(tokenIn, tokenOut, amountIn, WETH as Address),
      this.getMultihopV2Quote(tokenIn, tokenOut, amountIn, USDC as Address),
      this.getDirectQuote(tokenIn, tokenOut, amountIn),
      this.getMultihopQuote(tokenIn, tokenOut, amountIn, WETH as Address),
      this.getMultihopQuote(tokenIn, tokenOut, amountIn, USDC as Address),
    ]);

    // Return the best quote
    const quotes = _quotes.filter(
      (q): q is PriceQuote => q !== null
    );

    if (quotes.length === 0) {
      return null;
    }

    return quotes.reduce((best, current) =>
      current.amountOut > best.amountOut ? current : best
    );
  }

  private async getDirectV2Quote(
    tokenIn: Address,
    tokenOut: Address,
    amountIn: bigint
  ): Promise<PriceQuote | null> {
    const pairAddress = this.getUniV2PairAddress(tokenIn, tokenOut);
    const router = getUniV2RouterContract(this.client);
    const pairContract = getUniV2PairContract(pairAddress, this.client);

    try {
      const zeroForOne = tokenIn.toLowerCase() < tokenOut.toLowerCase()
      const [reserve0, reserve1] = await pairContract.read.getReserves();
      const reserveIn = zeroForOne ? reserve0 : reserve1;
      const reserveOut = zeroForOne ? reserve1 : reserve0;
      const result = await router.read.getAmountOut([amountIn, reserveIn, reserveOut])
      if (result > 0n) {
        return {
          tokenIn,
          tokenOut,
          amountIn,
          amountOut: result,
          path: [{ tokenIn, tokenOut, v2Pool: pairAddress, v3Pool: null }]
        }
      }
    } catch (error) {
      return null;
    }

    return null;
  }

  /**
   * Get quote for direct swap
   */
  private async getDirectQuote(
    tokenIn: Address,
    tokenOut: Address,
    amountIn: bigint
  ): Promise<PriceQuote | null> {

    const potentialPools = this.db.getV3PoolsForPair(tokenIn, tokenOut);
    const quoterContract = getUniV3QuoterContract(this.client)

    const quotes: (PriceQuote | undefined)[] = await Promise.all(
      potentialPools.map(async (pool) => {
        try {
          const result = await quoterContract.simulate.quoteExactInputSingle([{
            tokenIn,
            tokenOut,
            fee: pool.fee,
            amountIn,
            sqrtPriceLimitX96: 0n,
          }])
          const amountOut = result.result[0];
          if (amountOut > 0n) {
            return {
              tokenIn,
              tokenOut,
              amountIn,
              amountOut,
              path: [{ tokenIn, tokenOut, v3Pool: pool, v2Pool: null }],
            };
          }
        } catch (error) {
          const tokenInInfo = this.db.getToken(tokenIn);
          const tokenOutInfo = this.db.getToken(tokenOut);
          if (!tokenInInfo || !tokenOutInfo) return;
          return;
        }
      })
    )

    let bestQuote: PriceQuote | undefined = undefined;
    for (const quote of quotes) {
      if (!quote) continue;
      if (!bestQuote || quote.amountOut > bestQuote.amountOut) {
        bestQuote = quote;
      }
    }


    return bestQuote ?? null;
  }

  private async getMultihopV2Quote(tokenIn: Address, tokenOut: Address, amountIn: bigint, intermediate: Address): Promise<PriceQuote | null> {
    // Skip if tokenIn is already the intermediate
    if (tokenIn.toLowerCase() === intermediate.toLowerCase()) {
      return null;
    }

    // Skip if tokenOut is the intermediate (would be direct)
    if (tokenOut.toLowerCase() === intermediate.toLowerCase()) {
      return null;
    }

    const bestFirstHop = await this.getDirectV2Quote(tokenIn, intermediate, amountIn);
    if (!bestFirstHop) return null;
    const bestSecondHop = await this.getDirectV2Quote(intermediate, tokenOut, bestFirstHop.amountOut);
    if (!bestSecondHop) return null;

    return {
      tokenIn,
      tokenOut,
      amountIn,
      amountOut: bestSecondHop.amountOut,
      path: [
        ...bestFirstHop.path,
        ...bestSecondHop.path,
      ],
    };
  }

  /**
   * Get quote for multihop swap through intermediate token
   */
  private async getMultihopQuote(
    tokenIn: Address,
    tokenOut: Address,
    amountIn: bigint,
    intermediate: Address
  ): Promise<PriceQuote | null> {
    // Skip if tokenIn is already the intermediate
    if (tokenIn.toLowerCase() === intermediate.toLowerCase()) {
      return null;
    }

    // Skip if tokenOut is the intermediate (would be direct)
    if (tokenOut.toLowerCase() === intermediate.toLowerCase()) {
      return null;
    }

    const bestFirstHop = await this.getDirectQuote(tokenIn, intermediate, amountIn);
    if (!bestFirstHop) return null;

    const bestSecondHop = await this.getDirectQuote(intermediate, tokenOut, bestFirstHop.amountOut);
    if (!bestSecondHop) return null;

    return {
      tokenIn,
      tokenOut,
      amountIn,
      amountOut: bestSecondHop.amountOut,
      path: [
        ...bestFirstHop.path,
        ...bestSecondHop.path,
      ],
    };
  }

  getUniV2PairAddress(tokenA: Address, tokenB: Address): Address {
    /**
     * address pair = address(uint160(bytes20(keccak256(abi.encodePacked(
       hex'ff',
       factory,
       keccak256(abi.encodePacked(token0, token1)),
       hex'96e8ac4277198ff8b6f785478aa9a39f403cb768dd02cbee326c3e7da348845f'
     ))));
     */
    const token0 = tokenA.toLowerCase() < tokenB.toLowerCase() ? tokenA : tokenB;
    const token1 = tokenA.toLowerCase() < tokenB.toLowerCase() ? tokenB : tokenA;
    const packedArgs = encodePacked([`bytes1`, `address`, `bytes32`, `bytes32`], [
      "0xff",
      UNISWAP_V2_FACTORY,
      keccak256(encodePacked(["address", "address"], [token0, token1])),
      "0x96e8ac4277198ff8b6f785478aa9a39f403cb768dd02cbee326c3e7da348845f"
    ]);
    const hash = keccak256(packedArgs);
    const address = `0x${hash.slice(26)}` as `0x${string}`
    return address;
  }
}
