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
  isV3: boolean;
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
  private checkInterval = 6000; // Check every 6 seconds
  private blacklist: Set<string>;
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
    this.blacklist = new Set();
    this.onOpportunity = onOpportunity;
  }

  async start() {
    if (this.isRunning) {
      console.log('Opportunity detector already running');
      return;
    }

    this.isRunning = true;
    this.initBlacklist();
    this.startChecking();
  }

  stop() {
    this.isRunning = false;
    console.log('Opportunity detector stopped');
  }

  private initBlacklist() {
    this.blacklist.add("0x40fd72257597aa14c7231a7b1aaa29fce868f677");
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

      if (this.blacklist.has(tokenInfo.address.toLowerCase())) continue;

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

      if (this.blacklist.has(token)) continue;

      const value = this.getValueInUNI(balance.total, spotPrice.uni_per_unit, balance.token.decimals);
      theoreticalTokenUNIValues.set(token, BigInt(value.toString()));
    }

    const top20TotalTokensByValue = Array.from(theoreticalTokenUNIValues.entries())
      .sort((a, b) => Number(b[1] - a[1]))
      .slice(0, 50);

    const top20AssetsToBeReleased = this.extractTopAssets(top20TotalTokensByValue, totalTokenBalances).sort((a, b) => Number(b.value - a.value)).slice(0, 20);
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
    const table = [];
    const priceQuotesPromises = [];
    let totalOut = BigInt(0);
    for (const { info, amount, quote, quote2, amount2, value, balance } of top20AssetsToBeReleased) {
      const balance = totalTokenBalances.get(info.address!);
      if (!balance) continue;
      const spotPrice = spotPrices.get(quote.address!);
      if (!spotPrice) continue;

      top20AssetsUNIValue += value;
      const isLP = info.name !== quote.name;
      const address = isLP ? quote.address : info.address;
      const name = isLP ? `LP'd ${quote.name} + ${quote2?.name}` : info.name;
      const symbol = isLP ? `${quote.symbol}/${quote2?.symbol}` : info.symbol;
      const worthUNI = formatUnits(value, 18);
      const bal = formatUnits(amount, info.decimals);
      const bal2 = formatUnits(amount2 ?? 0n, quote2?.decimals ?? 18);

      table.push({
        name,
        symbol,
        address,
        value: worthUNI,
        balance: bal,
        spot: spotPrice.uni_per_unit
      })

      if (isLP) {
        executeParams.lpTokens.push(info.address as Address)
      }
      executeParams.assetsToRelease.push(info.address as Address)
      if (balance.via_v3.length > 0) {
        for (const v3 of balance.via_v3) {
          if (!executeParams.v3Collections.some((s) => s.pool === v3.pool.address)) {
            executeParams.v3Collections.push({
              pool: v3.pool.address as Address,
              amount0Requested: maxUint128,
              amount1Requested: maxUint128
            })
          }
        }
      }

      if (quote.address.toLowerCase() !== UNI_TOKEN.toLowerCase()) {
        if (isLP) {
          const otherUnderlyingToken = info.token0 === quote.address ? info.token1 : info.token0;
          const otherAmount = info.token0 === quote.address ? info.amount1 : info.amount0;
          if (otherAmount && BigInt(otherAmount) > 0n) {
            console.log("OTHER")
            priceQuotesPromises.push(
              this.pricing.getBestQuote(otherUnderlyingToken as Address, UNI_TOKEN, BigInt(otherAmount))
                .then((priceQuote) => {
                  if (!priceQuote) return;
                  totalOut += priceQuote.amountOut;
                  for (const hop of priceQuote.path) {
                    if (hop.v2Pool !== null) {
                      swapInstructionsWithTokenOut.push({
                        isV3: false,
                        pool: hop.v2Pool as Address,
                        token: hop.tokenIn,
                        tokenOut: hop.tokenOut
                      })
                    } else if (hop.v3Pool !== null) {
                      swapInstructionsWithTokenOut.push({
                        isV3: true,
                        pool: hop.v3Pool.address as Address,
                        token: hop.tokenIn,
                        tokenOut: hop.tokenOut
                      })
                    }
                  }
                })
            )
          }
        }

        priceQuotesPromises.push(
          this.pricing.getBestQuote(quote.address as Address, UNI_TOKEN, amount)
            .then((priceQuote) => {
              if (!priceQuote) throw new Error(`No price quote found for ${quote.name} ${quote.symbol} `)
              totalOut += priceQuote.amountOut;
              for (const hop of priceQuote.path) {
                if (hop.v2Pool !== null) {
                  swapInstructionsWithTokenOut.push({
                    isV3: false,
                    pool: hop.v2Pool,
                    token: hop.tokenIn,
                    tokenOut: hop.tokenOut
                  })
                } else if (hop.v3Pool !== null) {
                  swapInstructionsWithTokenOut.push({
                    isV3: true,
                    pool: hop.v3Pool.address as Address,
                    token: hop.tokenIn,
                    tokenOut: hop.tokenOut
                  })
                }
              }
            })
        )
      }

      v2LpWithdrawals += isLP ? 1 : 0;
      v3FeeCollections += balance.via_v3.length;
    }
    await Promise.all(priceQuotesPromises);
    console.table(table);
    console.log(`Total: Calculated UNI: ${formatUnits(top20AssetsUNIValue, 18)} UNI | Quoted UNI: ${formatUnits(totalOut, 18)} UNI | LP Withdrawals: ${v2LpWithdrawals} | V3 Collects: ${v3FeeCollections} `);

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
    consolidatedSwapRoutes.push(
      ...usdcSwaps.map((s) => ({ pool: s.pool, token: s.token, isV3: s.isV3 })),
      ...wethSwaps.map((s) => ({ pool: s.pool, token: s.token, isV3: s.isV3 })),
      ...uniSwaps.map((s) => ({ pool: s.pool, token: s.token, isV3: s.isV3 }))
    );
    if (wethSwaps.length > 0) {
      consolidatedSwapRoutes.push({
        token: WETH.toLowerCase() as Address,
        pool: UNI_WETH_POOL.toLowerCase() as Address,
        isV3: true,
      })
    }
    if (usdcSwaps.length > 0) {
      consolidatedSwapRoutes.push({
        token: USDC.toLowerCase() as Address,
        pool: UNI_USDC_POOL.toLowerCase() as Address,
        isV3: true
      })
    }
    const dedupedInputTokens: SwapInstruction[] = [];
    for (const route of consolidatedSwapRoutes) {
      if (!dedupedInputTokens.some((s) => s.token.toLowerCase() === route.token.toLowerCase())) {
        dedupedInputTokens.push(route);
      }
    }
    executeParams.swaps = dedupedInputTokens;

    if (top20AssetsUNIValue >= BigInt(parseUnits("3500", 18))) {
      if (this.onOpportunity) {
        await this.onOpportunity(executeParams);
      }
    } else {
      console.log("😅 Skipping opportunity execution due to low UNI value")
    }


    return executeParams;

  }


  extractTopAssets(topTokensByValue: [string, bigint][], totalBalances: Map<string, TotalTokenBalance>) {
    const individualAssets: Array<{ info: TokenRow, quote: TokenRow, quote2?: TokenRow, amount: bigint, amount2?: bigint, balance: TotalTokenBalance, value: bigint }> = [];
    for (const [token, value] of topTokensByValue) {
      const balance = totalBalances.get(token);
      if (!balance) continue;

      const spotPrice = this.db.getTokenSpotPrice(token as Address);
      if (!spotPrice) continue;

      if (balance.direct > 0 || balance.fee > 0) {
        individualAssets.push({
          info: balance.token,
          quote: balance.token,
          amount: balance.direct + balance.fee,
          balance,
          value: this.getValueInUNI(balance.direct + balance.fee, spotPrice.uni_per_unit, balance.token.decimals)
        })

      }

      if (balance.lp > 0) {
        for (const viaLp of balance.via_lp) {
          const token2 = viaLp.lp.token0! === balance.token.address ? viaLp.lp.token1! : viaLp.lp.token0!;
          const token2TotalBalance = totalBalances.get(token2)!
          const viaLp2 = token2TotalBalance.via_lp.find(via => via.lp.address === viaLp.lp.address)!;
          const spotPrice2 = this.db.getTokenSpotPrice(token2 as Address)!;
          const value = this.getValueInUNI(viaLp.amount, spotPrice.uni_per_unit, balance.token.decimals);
          const value2 = this.getValueInUNI(viaLp2.amount, spotPrice2.uni_per_unit, token2TotalBalance.token.decimals);
          individualAssets.push({
            info: viaLp.lp,
            quote: balance.token,
            quote2: token2TotalBalance.token,
            amount: viaLp.amount,
            amount2: viaLp2?.amount,
            balance,
            value: value + value2
          })
        }
      }
    }

    return individualAssets;
  }

  getValueInUNI(amount: bigint, uniPerUnit: string, decimals: number) {
    return BigInt(
      JSBI.divide(
        JSBI.multiply(
          JSBI.BigInt(amount.toString()),
          JSBI.BigInt(uniPerUnit)
        ),
        JSBI.BigInt(parseUnits("1", decimals).toString())).toString()
    )
  }

}
