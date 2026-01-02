import JSBI from 'jsbi';
import { formatUnits, maxUint128, type Address, type PublicClient } from 'viem';
import { getFirepitContract } from '../contracts';
import { UniBurnerDB, type TokenRow } from '../db/schema';
import { PricingEngine } from '../pricing';
import { TotalTokenBalance } from './total_balance';
import { parseUnits } from 'ethers';
import { UNI_TOKEN, UNI_USDC_POOL, UNI_WETH_POOL, USDC, WETH } from '../constants';

export type ExecuteParams = {
  lpTokens: Address[];
  assetsToRelease: Address[];
  v3Collections: Array<V3Collection>;
  swaps: Array<SwapInstruction>;
  minProfit: bigint;
}

export type V3Collection = {
  pool: Address;
  amount0Requested: bigint;
  amount1Requested: bigint;
}

export type SwapInstruction = {
  pool: Address;
  token: Address;
}

export type SwapInstructionWithTokenOut = SwapInstruction & {
  tokenOut: Address;
}

export class OpportunityDetector {
  private client: PublicClient;
  private db: UniBurnerDB;
  private pricing: PricingEngine;
  private isRunning = false;
  private checkInterval = 60_000; // Check every 60 seconds
  private onOpportunity?: (opportunity: ExecuteParams) => Promise<void>;

  constructor(
    client: PublicClient,
    db: UniBurnerDB,
    pricing: PricingEngine,
    onOpportunity?: (opportunity: ExecuteParams) => Promise<void>
  ) {
    this.client = client;
    this.db = db;
    this.pricing = pricing;
    this.onOpportunity = onOpportunity;
  }

  async start() {
    if (this.isRunning) {
      console.log('Opportunity detector already running');
      return;
    }

    this.isRunning = true;
    this.startChecking();
  }

  stop() {
    this.isRunning = false;
    console.log('Opportunity detector stopped');
  }

  private startChecking() {
    const check = async () => {
      if (!this.isRunning) return;

      try {
        console.log("Checking for arbitrage opportunity...")
        const checkForOpportunityStart = Date.now();
        await this.checkForOpportunity();
        const checkForOpportunityEnd = Date.now();
        console.log(`Check for opportunity took ${checkForOpportunityEnd - checkForOpportunityStart}ms`);
      } catch (error) {
        console.error('Error checking for opportunity:', error);
      }

      // Schedule next check
      setTimeout(check, this.checkInterval);
    };

    check();
  }

  async checkForOpportunity(): Promise<ExecuteParams | null> {
    // Get current threshold and MAX_RELEASE_LENGTH from Firepit
    const firepitContract = getFirepitContract(this.client);
    const [threshold, maxReleaseLength] = await Promise.all([
      firepitContract.read.threshold(),
      firepitContract.read.MAX_RELEASE_LENGTH(),
    ]);

    // Token Address -> Balance
    const balances = this.db.getAllBalances();
    const v3Pools = this.db.getAllV3Pools();
    const tokenInfos = this.db.getAllTokensMap();
    const spotPrices = this.db.getAllTokenSpotPricesMap();

    const totalTokenBalances: Map<string, TotalTokenBalance> = new Map();
    for (const balance of balances) {
      const balanceAmount = BigInt(balance.balance);
      if (balanceAmount === 0n) continue;

      const tokenInfo = tokenInfos.get(balance.token);
      if (!tokenInfo) continue;

      if (tokenInfo.is_lp_token) {
        if (!tokenInfo.token0 || !tokenInfo.token1) continue;
        if (!tokenInfo.amount0 || !tokenInfo.amount1) continue;

        if (!totalTokenBalances.has(balance.token)) {
          totalTokenBalances.set(balance.token, new TotalTokenBalance(tokenInfo))
        }
        totalTokenBalances.get(balance.token)!.addDirect(BigInt(balanceAmount));

        const tokenInfo0 = tokenInfos.get(tokenInfo.token0);
        const tokenInfo1 = tokenInfos.get(tokenInfo.token1);
        if (!tokenInfo0 || !tokenInfo1) continue;

        if (!totalTokenBalances.has(tokenInfo.token0)) {
          totalTokenBalances.set(tokenInfo.token0, new TotalTokenBalance(tokenInfo0))
        }
        if (!totalTokenBalances.has(tokenInfo.token1)) {
          totalTokenBalances.set(tokenInfo.token1, new TotalTokenBalance(tokenInfo1))
        }

        totalTokenBalances.get(tokenInfo.token0)!.addViaLP(tokenInfo, BigInt(tokenInfo.amount0));
        totalTokenBalances.get(tokenInfo.token1)!.addViaLP(tokenInfo, BigInt(tokenInfo.amount1));
      } else {
        if (!totalTokenBalances.has(balance.token)) {
          totalTokenBalances.set(balance.token, new TotalTokenBalance(tokenInfo))
        }
        totalTokenBalances.get(balance.token)!.addDirect(BigInt(balanceAmount));
      }
    }
    for (const v3Pool of v3Pools) {
      const fee0 = BigInt(v3Pool.uncollected_fee0);
      const fee1 = BigInt(v3Pool.uncollected_fee1);

      if (!totalTokenBalances.has(v3Pool.token0)) {
        totalTokenBalances.set(v3Pool.token0, new TotalTokenBalance(tokenInfos.get(v3Pool.token0)!));
      }
      if (!totalTokenBalances.has(v3Pool.token1)) {
        totalTokenBalances.set(v3Pool.token1, new TotalTokenBalance(tokenInfos.get(v3Pool.token1)!));
      }

      totalTokenBalances.get(v3Pool.token0)!.addViaV3Fees(v3Pool, fee0);
      totalTokenBalances.get(v3Pool.token1)!.addViaV3Fees(v3Pool, fee1);
    }

    for (const balance of totalTokenBalances.values()) {
      balance.truncateV3Fees();
    }

    const theoreticalTokenUNIValues: Map<string, bigint> = new Map();
    for (const [token, balance] of totalTokenBalances) {
      const spotPrice = spotPrices.get(token);
      if (!spotPrice) continue;

      const value = JSBI.multiply(JSBI.BigInt(balance.total.toString()), JSBI.BigInt(spotPrice.uni_per_unit));
      theoreticalTokenUNIValues.set(token, BigInt(value.toString()));
    }

    const top20TotalTokensByValue = Array.from(theoreticalTokenUNIValues.entries())
      .sort((a, b) => Number(b[1] - a[1]))
      .slice(0, 20);

    const top20AssetsToBeReleased = this.extractTopAssets(top20TotalTokensByValue, totalTokenBalances).sort((a, b) => Number(b.amount - a.amount)).slice(0, 20);
    let top20AssetsUNIValue = BigInt(0);
    let v2LpWithdrawals = 0;
    let v3FeeCollections = 0;

    const executeParams: ExecuteParams = {
      lpTokens: [],
      assetsToRelease: [],
      v3Collections: [],
      swaps: [],
      minProfit: parseUnits("10", 18)
    };
    const swapInstructionsWithTokenOut: SwapInstructionWithTokenOut[] = [];

    console.log("================ TOP 20 ASSETS BY VALUE ==================");
    const priceQuotesPromises = [];
    for (const { info, amount, quote, balance } of top20AssetsToBeReleased) {
      const balance = totalTokenBalances.get(info.address!);
      if (!balance) continue;
      const spotPrice = spotPrices.get(quote.address!);
      if (!spotPrice) continue;

      const value = BigInt(JSBI.multiply(JSBI.BigInt(amount.toString()), JSBI.BigInt(spotPrice.uni_per_unit)).toString());
      top20AssetsUNIValue += value;

      const isLP = info.name !== quote.name;
      const name = isLP ? `LP'd ${quote.name}` : info.name;
      const symbol = isLP ? quote.symbol : info.symbol;
      const worthUNI = formatUnits(value, 18);
      const bal = formatUnits(amount, info.decimals);

      console.log(`${name} (${symbol}): ${worthUNI} UNI (Bal: ${bal})`)

      if (isLP) {
        executeParams.lpTokens.push(info.address as Address)
      }
      executeParams.assetsToRelease.push(info.address as Address)
      if (balance.via_v3.length > 0) {
        for (const v3 of balance.via_v3) {
          executeParams.v3Collections.push({
            pool: v3.pool.address as Address,
            amount0Requested: maxUint128,
            amount1Requested: maxUint128
          })
        }
      }

      if (quote.address.toLowerCase() !== UNI_TOKEN.toLowerCase()) {

        // if (isLP) {
        //   const otherUnderlyingToken = info.token0 === quote.address ? info.token1 : info.token0;
        //   const otherAmount = info.token0 === quote.address ? info.amount1 : info.amount0;
        //   if (otherAmount && BigInt(otherAmount) > 0n) {
        //     priceQuotesPromises.push(
        //       this.pricing.getBestQuote(otherUnderlyingToken as Address, UNI_TOKEN, BigInt(otherAmount))
        //         .then((priceQuote) => {
        //           if (!priceQuote) return;
        //           for (const hop of priceQuote.path) {
        //             swapInstructionsWithTokenOut.push({
        //               pool: hop.pool.address as Address,
        //               token: hop.tokenIn,
        //               tokenOut: hop.tokenOut
        //             })
        //           }
        //         })
        //     )
        //   }
        // }

        priceQuotesPromises.push(
          this.pricing.getBestQuote(quote.address as Address, UNI_TOKEN, amount)
            .then((priceQuote) => {
              if (!priceQuote) throw new Error(`No price quote found for ${quote.name} ${quote.symbol}`)
              for (const hop of priceQuote.path) {
                swapInstructionsWithTokenOut.push({
                  pool: hop.pool.address as Address,
                  token: hop.tokenIn,
                  tokenOut: hop.tokenOut
                })
              }
            })
        )
      }

      v2LpWithdrawals += isLP ? 1 : 0;
      v3FeeCollections += balance.via_v3.length;
    }
    await Promise.all(priceQuotesPromises);
    console.log(`Total: UNI Value: ${formatUnits(top20AssetsUNIValue, 18)} UNI | LP Withdrawals: ${v2LpWithdrawals} | V3 Collects: ${v3FeeCollections}`);

    const consolidatedSwapRoutes: SwapInstruction[] = [];
    const swapsByTargetToken: Map<Address, SwapInstructionWithTokenOut[]> = new Map();
    for (const swap of swapInstructionsWithTokenOut) {
      const tokenOut = swap.tokenOut;
      if (!swapsByTargetToken.has(tokenOut)) {
        swapsByTargetToken.set(tokenOut, []);
      }
      if (!swapsByTargetToken.get(tokenOut)!.find((s) => s.pool === swap.pool && s.token === swap.token && s.tokenOut === swap.tokenOut)) {
        swapsByTargetToken.get(tokenOut)!.push(swap);
      }
    }

    // Add to consolidated swap routes all swaps where target token = USDC
    // Add to consolidated swap routes all swaps where target token = WETH
    // Add to consolidated swap routes all swaps where target token = UNI
    // Add to consolidated swap routes a WETH -> UNI swap (if >0 swaps exist to target WETH)
    // Add to consolidated swap routes a USDC -> UNI swap (if >0 swaps exist to target USDC)
    const usdcSwaps = swapsByTargetToken.get(USDC)!;
    const wethSwaps = swapsByTargetToken.get(WETH)!
    const uniSwaps = swapsByTargetToken.get(UNI_TOKEN)!.filter((s) => s.token.toLowerCase() === WETH || s.token.toLowerCase() === USDC);
    consolidatedSwapRoutes.push(...usdcSwaps.map((s) => ({ pool: s.pool, token: s.token })), ...wethSwaps.map((s) => ({ pool: s.pool, token: s.token })), ...uniSwaps.map((s) => ({ pool: s.pool, token: s.token })));
    if (wethSwaps.length > 0) {
      consolidatedSwapRoutes.push({
        token: WETH,
        pool: UNI_WETH_POOL
      })
    }
    if (usdcSwaps.length > 0) {
      consolidatedSwapRoutes.push({
        token: USDC,
        pool: UNI_USDC_POOL
      })
    }
    const dedupedInputTokens: SwapInstruction[] = [];
    for (const route of consolidatedSwapRoutes) {
      if (!dedupedInputTokens.some((s) => s.token === route.token)) {
        dedupedInputTokens.push(route);
      }
    }
    executeParams.swaps = dedupedInputTokens;

    if (this.onOpportunity) {
      await this.onOpportunity(executeParams);
    }

    return executeParams;

    // Get all available tokens from three sources:
    // 1. ERC-20 tokens in TOKEN_JAR
    // 2. Underlying tokens of LP tokens in TOKEN_JAR
    // 3. Uncollected V3 fees

    // const allTokenValues: TokenValue[] = [];

    // // 1. Process TOKEN_JAR balances
    // for (const balance of balances) {
    //   const tokenInfo = this.db.getToken(balance.token as Address);
    //   if (!tokenInfo) continue;

    //   const balanceAmount = BigInt(balance.balance);
    //   if (balanceAmount === 0n) continue;

    //   if (tokenInfo.is_lp_token) {
    //     // For LP tokens, calculate underlying value
    //     try {
    //       const uniValue = await this.pricing.getLPTokenUNIValue(
    //         balance.token as Address,
    //         balanceAmount
    //       );

    //       allTokenValues.push({
    //         token: balance.token as Address,
    //         balance: balanceAmount,
    //         valueInUNI: uniValue,
    //         isLPToken: true,
    //       });
    //     } catch (error) {
    //       console.error(`Error getting LP token value for ${balance.token}:`, error);
    //     }
    //   } else {
    //     // For regular tokens, get direct UNI value
    //     try {
    //       const uniValue = await this.pricing.getUNIValue(
    //         balance.token as Address,
    //         balanceAmount
    //       );

    //       allTokenValues.push({
    //         token: balance.token as Address,
    //         balance: balanceAmount,
    //         valueInUNI: uniValue,
    //         isLPToken: false,
    //       });
    //     } catch (error) {
    //       console.error(`Error getting token value for ${balance.token}:`, error);
    //     }
    //   }
    // }

    // // 2. Process uncollected V3 fees
    // for (const pool of v3Pools) {
    //   const fee0 = BigInt(pool.uncollected_fee0);
    //   const fee1 = BigInt(pool.uncollected_fee1);

    //   if (fee0 > 0n) {
    //     try {
    //       const uniValue = await this.pricing.getUNIValue(pool.token0 as Address, fee0);

    //       allTokenValues.push({
    //         token: pool.token0 as Address,
    //         balance: fee0,
    //         valueInUNI: uniValue,
    //         isLPToken: false,
    //         needsCollection: true,
    //         poolAddress: pool.address as Address,
    //       });
    //     } catch (error) {
    //       console.error(`Error getting V3 fee value for ${pool.token0}:`, error);
    //     }
    //   }

    //   if (fee1 > 0n) {
    //     try {
    //       const uniValue = await this.pricing.getUNIValue(pool.token1 as Address, fee1);

    //       allTokenValues.push({
    //         token: pool.token1 as Address,
    //         balance: fee1,
    //         valueInUNI: uniValue,
    //         isLPToken: false,
    //         needsCollection: true,
    //         poolAddress: pool.address as Address,
    //       });
    //     } catch (error) {
    //       console.error(`Error getting V3 fee value for ${pool.token1}:`, error);
    //     }
    //   }
    // }

    // // Sort by UNI value descending
    // allTokenValues.sort((a, b) => {
    //   if (a.valueInUNI > b.valueInUNI) return -1;
    //   if (a.valueInUNI < b.valueInUNI) return 1;
    //   return 0;
    // });

    // // Take top MAX_RELEASE_LENGTH tokens
    // const topTokens = allTokenValues.slice(0, Number(maxReleaseLength));

    // // Calculate total UNI value
    // const totalValueUNI = topTokens.reduce((sum, t) => sum + t.valueInUNI, 0n);

    // console.log(`Top ${topTokens.length} tokens worth ${totalValueUNI.toString()} UNI (threshold: ${threshold.toString()} UNI)`);

    // // Check if opportunity exists
    // if (totalValueUNI <= threshold) {
    //   return null; // Not profitable
    // }

    // // Create opportunity
    // const v3PoolsToCollect = topTokens
    //   .filter((t) => t.needsCollection && t.poolAddress)
    //   .map((t) => {
    //     const pool = this.db.getV3Pool(t.poolAddress!);
    //     return {
    //       pool: pool!.address as Address,
    //       token0: pool!.token0 as Address,
    //       token1: pool!.token1 as Address,
    //       fee: pool!.fee,
    //       uncollectedFee0: BigInt(pool!.uncollected_fee0),
    //       uncollectedFee1: BigInt(pool!.uncollected_fee1),
    //     };
    //   });

    // const opportunity: ArbitrageOpportunity = {
    //   totalValueUNI,
    //   threshold: threshold as bigint,
    //   tokens: topTokens,
    //   v3PoolsToCollect,
    //   timestamp: Date.now(),
    // };

    // console.log('🔥 OPPORTUNITY FOUND!');
    // console.log(`  Total value: ${totalValueUNI.toString()} UNI`);
    // console.log(`  Threshold: ${threshold.toString()} UNI`);
    // console.log(`  Potential profit: ${(totalValueUNI - (threshold as bigint)).toString()} UNI (before costs)`);
    // console.log(`  Tokens: ${topTokens.length}`);
    // console.log(`  V3 pools to collect: ${v3PoolsToCollect.length}`);

    // // Save to database
    // const oppId = this.db.insertOpportunity({
    //   totalValueUNI,
    //   threshold: threshold as bigint,
    //   tokenCount: topTokens.length,
    // });

    // for (const token of topTokens) {
    //   this.db.insertOpportunityToken(oppId, token);
    // }

    // // Call callback if provided
    // if (this.onOpportunity) {
    //   await this.onOpportunity(opportunity);
    // }

    // return opportunity;
  }


  extractTopAssets(topTokensByValue: [string, bigint][], totalBalances: Map<string, TotalTokenBalance>) {
    const individualAssets: Array<{ info: TokenRow, quote: TokenRow, amount: bigint, balance: TotalTokenBalance }> = [];
    for (const [token, value] of topTokensByValue) {
      const balance = totalBalances.get(token);
      if (!balance) continue;

      if (balance.direct > 0 || balance.fee > 0) {
        individualAssets.push({
          info: balance.token,
          quote: balance.token,
          amount: balance.direct + balance.fee,
          balance
        })
      }

      if (balance.lp > 0) {
        for (const viaLp of balance.via_lp) {
          individualAssets.push({
            info: viaLp.lp,
            quote: balance.token,
            amount: viaLp.amount,
            balance
          })
        }
      }
    }

    return individualAssets;
  }

}
