import type { Address, Log, PublicClient, WatchBlocksReturnType, WatchEventReturnType } from 'viem';
import { createPublicClient, parseAbiItem, webSocket } from 'viem';
import { mainnet } from 'viem/chains';
import { TOKEN_JAR, UNI_TOKEN, UNISWAP_V3_FACTORY, USDC, WETH } from '../constants';
import { getERC20Contract, getUniV3PoolContract } from '../contracts';
import { UniBurnerDB, type V3PoolRow } from '../db/schema';
import type { PricingEngine } from '../pricing';
import { chunkArray } from '../utils';

const TRANSFER_EVENT = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');
const POOL_CREATED_EVENT = parseAbiItem(
  'event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)'
);
const V3_SWAP_EVENT = parseAbiItem(
  "event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)"
)
const V3_FLASH_EVENT = parseAbiItem(
  "event Flash(address indexed sender,address indexed recipient,uint256 amount0,uint256 amount1,uint256 paid0,uint256 paid1)"
);
const V3_COLLECT_EVENT = parseAbiItem(
  "event CollectProtocol(address indexed sender, address indexed recipient, uint128 amount0, uint128 amount1)"
)

interface TransferLog {
  address: Address;
  blockNumber: bigint;
  args: {
    from: Address;
    to: Address;
    value: bigint;
  };
}

interface PoolCreatedLog {
  address: Address;
  blockNumber: bigint;
  args: {
    token0: Address;
    token1: Address;
    fee: number;
    pool: Address;
  }
}

export class Indexer {
  private pricing: PricingEngine;
  private client: PublicClient;
  private wsClient: PublicClient | null = null;
  private db: UniBurnerDB;
  private isRunning = false;
  private forceReprice = false;
  private wsRpcUrl: string;
  private unwatchFns: Array<WatchBlocksReturnType | WatchEventReturnType> = [];

  constructor(client: PublicClient, db: UniBurnerDB, pricing: PricingEngine, wsRpcUrl: string, forceReprice: boolean) {
    this.client = client;
    this.pricing = pricing;
    this.db = db;
    this.wsRpcUrl = wsRpcUrl;
    this.forceReprice = forceReprice;
  }

  async start() {
    if (this.isRunning) {
      console.log('Indexer already running');
      return;
    }

    this.isRunning = true;
    console.log('Starting indexer...');

    // await this.pricing.updateSpotUNIValueForTokens([UNI_TOKEN])
    if (this.forceReprice) {
      const allTokens = this.db.getAllTokens().map((t) => t.address);
      await this.pricing.updateSpotUNIValueForTokens(allTokens);
    }

    // Initial sync
    await this.historicalSync();

    // Start real-time monitoring via websocket
    await this.startWebsocketSync();
  }

  stop() {
    this.isRunning = false;

    // Unwatch all subscriptions
    for (const unwatch of this.unwatchFns) {
      unwatch();
    }
    this.unwatchFns = [];

    console.log('Indexer stopped');
  }

  private async historicalSync() {
    console.log("Performing historical sync...");
    await this.ensureTokenMetadata(WETH);
    await this.ensureTokenMetadata(USDC);
    await this.ensureTokenMetadata(UNI_TOKEN)

    let currentBlock = await this.client.getBlockNumber();

    // Check last synced block for transfers
    const transferSync = this.db.getSyncState('token_jar_transfers');
    let transferFromBlock = transferSync ? BigInt(transferSync.block_number) + 1n : 24028202n; // Token Jar deployment block

    // Check last synced block for pools
    const poolSync = this.db.getSyncState('v3_pools');
    let poolFromBlock = poolSync ? BigInt(poolSync.block_number) + 1n : 12369621n; // V3 deployment block

    while (transferFromBlock < currentBlock || poolFromBlock < currentBlock) {
      console.log(`Syncing TOKEN_JAR transfers from block ${transferFromBlock} to ${currentBlock}`);
      console.log(`Syncing V3 pools from block ${poolFromBlock} to ${currentBlock}`);

      const [transferredTokens, poolsToUpdateFeesFor] = await Promise.all([
        this.syncTransfers(transferFromBlock, currentBlock, !transferSync),
        this.syncV3Pools(poolFromBlock, currentBlock)
      ])

      console.log(`Updating LP token underlying amount for ${transferredTokens.length} tokens`)
      console.log(`Updating V3 pool fees for ${poolsToUpdateFeesFor.length} pools`)
      await Promise.all([
        this.updateLPTokenUnderlyingAmounts(transferredTokens),
        this.updateV3PoolFees(poolsToUpdateFeesFor),
      ]);

      console.log(`Updating spot prices for ${transferredTokens.length} tokens`);
      await this.pricing.updateSpotUNIValueForTokens(transferredTokens);

      transferFromBlock = currentBlock;
      poolFromBlock = currentBlock;
      currentBlock = await this.client.getBlockNumber();
    }

    console.log("Initial sync complete")
  }

  private async startWebsocketSync() {
    console.log('Starting websocket sync...');

    // Create websocket client
    this.wsClient = createPublicClient({
      chain: mainnet,
      transport: webSocket(this.wsRpcUrl),
    });

    const unwatchBlocks = this.wsClient.watchBlockNumber({
      onBlockNumber: async (blockNumber) => {
        const logs = await this.client.getLogs({
          fromBlock: blockNumber,
          toBlock: blockNumber,
          events: [
            TRANSFER_EVENT,
            POOL_CREATED_EVENT,
            V3_SWAP_EVENT,
            V3_FLASH_EVENT,
            V3_COLLECT_EVENT
          ]
        })

        console.log(`Processing block ${blockNumber}`);
        const transferToLogs = logs.filter((log) => log.eventName === "Transfer" && log.args.to?.toLowerCase() === TOKEN_JAR.toLowerCase());
        const transferFromLogs = logs.filter((log) => log.eventName === "Transfer" && log.args.from?.toLowerCase() === TOKEN_JAR.toLowerCase());
        const v3PoolCreatedLogs = logs.filter((log) => log.eventName === "PoolCreated" && log.address.toLowerCase() === UNISWAP_V3_FACTORY.toLowerCase());

        const allRawTransferLogs = [...transferToLogs, ...transferFromLogs];
        const allTransferLogs = this.parseTransferLogs(allRawTransferLogs);
        const tokensToReprice = allTransferLogs.map((log) => log.address)
        if (allTransferLogs.length > 0) {
          console.log(`Received ${transferToLogs.length + transferFromLogs.length} Transfer events to / from ${TOKEN_JAR} `);
          await this.processTransferLogs(allTransferLogs);
          const highestTransferBlock = Math.max(...allRawTransferLogs.map(log => Number(log.blockNumber)));
          this.db.setSyncState("token_jar_transfers", BigInt(highestTransferBlock));

          // Update LP token amounts
          await this.updateLPTokenUnderlyingAmounts(allTransferLogs.map((x) => x.address));
        }


        const poolCreatedLogs = this.parsePoolCreatedLogs(v3PoolCreatedLogs);
        if (poolCreatedLogs.length > 0) {
          console.log(`Received ${v3PoolCreatedLogs.length} PoolCreated events`);
          const highestPoolCreatedBlock = Math.max(...poolCreatedLogs.map(log => Number(log.blockNumber)));
          await this.processPoolCreatedLogs(poolCreatedLogs);
          this.db.setSyncState("v3_pools", BigInt(highestPoolCreatedBlock));
        }

        // After processing Transfer and PoolCreated logs, fetch all v3 pools we track
        // and check if a Swap/Flash/CollectProtocol happened in any of them
        // Update the v3 uncollected fees for pools which were touched
        const allV3PoolsMap = this.db.getAllV3PoolsMap();
        const v3SwapLogs = logs.filter((log) => log.eventName === "Swap" && allV3PoolsMap.has(log.address.toLowerCase()));
        const v3FlashLogs = logs.filter((log) => log.eventName === "Flash" && allV3PoolsMap.has(log.address.toLowerCase()));
        const v3CollectProtocolLogs = logs.filter((log) => log.eventName === "CollectProtocol" && allV3PoolsMap.has(log.address.toLowerCase()));

        const poolsToUpdateFeesFor: V3PoolRow[] = [];
        const poolsToReprice: string[] = [];
        for (const swapLog of v3SwapLogs) {
          poolsToUpdateFeesFor.push(allV3PoolsMap.get(swapLog.address.toLowerCase())!);
          poolsToReprice.push(swapLog.address.toLowerCase())
        }
        for (const flashLog of v3FlashLogs) {
          poolsToUpdateFeesFor.push(allV3PoolsMap.get(flashLog.address.toLowerCase())!);
        }
        for (const collectProtocolLog of v3CollectProtocolLogs) {
          poolsToUpdateFeesFor.push(allV3PoolsMap.get(collectProtocolLog.address.toLowerCase())!);
        }

        const promises = [];
        if (poolsToUpdateFeesFor.length > 0) {
          promises.push(this.updateV3PoolFees(poolsToUpdateFeesFor));
        }
        if (poolsToReprice.length > 0) {
          promises.push(this.pricing.updateSpotUNIValueForPools(poolsToReprice));
        }
        if (tokensToReprice.length > 0) {
          promises.push(this.pricing.updateSpotUNIValueForTokens(tokensToReprice));
        }
        await Promise.all(promises);
      }
    })

    this.unwatchFns.push(unwatchBlocks)

    console.log('Websocket sync started');
  }

  private async syncTransfers(fromBlock: bigint, toBlock: bigint, isFirstSync = false) {
    const tokensTransferred: string[] = [];

    // Split into chunks to avoid RPC limits
    const chunkSize = 10000n;
    let currentFrom = fromBlock;

    while (currentFrom <= toBlock) {
      const currentTo = currentFrom + chunkSize - 1n > toBlock ? toBlock : currentFrom + chunkSize - 1n;

      const logsFetchStartTime = Date.now();
      const [logsTo, logsFrom] = await Promise.all([
        this.client.getLogs({
          address: undefined,
          event: TRANSFER_EVENT,
          args: {
            to: TOKEN_JAR as Address,
          },
          fromBlock: currentFrom,
          toBlock: currentTo,
        }),
        this.client.getLogs({
          address: undefined,
          event: TRANSFER_EVENT,
          args: {
            from: TOKEN_JAR as Address,
          },
          fromBlock: currentFrom,
          toBlock: currentTo,
        })
      ])

      const logsFetchEndTime = Date.now();
      const logsFetchDuration = logsFetchEndTime - logsFetchStartTime;

      // Process all transfer events
      const logsProcessStartTime = Date.now();
      const allLogs = [...logsTo, ...logsFrom];
      const transferLogs = this.parseTransferLogs(allLogs);
      await this.processTransferLogs(transferLogs, isFirstSync && currentFrom === fromBlock, currentFrom);
      const logsProcessEndTime = Date.now();
      const logsProcessDuration = logsProcessEndTime - logsProcessStartTime;

      for (const log of transferLogs) {
        if (!tokensTransferred.includes(log.address.toLowerCase())) {
          tokensTransferred.push(log.address.toLowerCase());
        }
      }

      // Update sync state
      this.db.setSyncState('token_jar_transfers', currentTo);

      console.log(`Synced transfers: blocks ${currentFrom} - ${currentTo}(${allLogs.length} events) | Fetching logs took ${logsFetchDuration}ms | Processing logs took ${logsProcessDuration} ms`);

      currentFrom = currentTo + 1n;
    }

    return tokensTransferred;
  }

  /**
   * Parse raw logs into typed TransferLog objects
   */
  private parseTransferLogs(logs: readonly Log[]): TransferLog[] {
    const transferLogs: TransferLog[] = [];

    for (const log of logs) {
      if (!('args' in log) || !log.args) continue;
      if (!log.blockNumber) continue; // blockNumber must exist

      const args = log.args as { from?: Address; to?: Address; value?: bigint };
      if (!args.from || !args.to || args.value === undefined) continue;

      transferLogs.push({
        address: log.address,
        blockNumber: log.blockNumber,
        args: {
          from: args.from,
          to: args.to,
          value: args.value,
        },
      });
    }

    return transferLogs;
  }

  private parsePoolCreatedLogs(logs: readonly Log[]): PoolCreatedLog[] {
    const poolCreatedLogs: PoolCreatedLog[] = [];

    for (const log of logs) {
      if (!('args' in log) || !log.args) continue;
      if (!log.blockNumber) continue;

      const args = log.args as { token0: Address; token1: Address; fee: number; pool: Address };
      if (!args.token0 || !args.token1 || args.fee === undefined || !args.pool) continue;

      poolCreatedLogs.push({
        address: log.address,
        blockNumber: log.blockNumber,
        args: {
          token0: args.token0,
          token1: args.token1,
          fee: args.fee,
          pool: args.pool,
        },
      });
    }

    return poolCreatedLogs;
  }

  private async processTransferLogs(logs: TransferLog[], shouldFetchBaseline = false, baselineBlock?: bigint) {
    // Parse transfer events and compute balance changes
    const balanceChanges = new Map<Address, bigint>();
    const tokensToFetch = new Set<Address>();
    let latestBlock = 0n;

    for (const log of logs) {
      const tokenAddress = log.address;
      const { from, to, value } = log.args;

      // Track latest block
      if (log.blockNumber && log.blockNumber > latestBlock) {
        latestBlock = log.blockNumber;
      }

      // Track tokens we've seen
      tokensToFetch.add(tokenAddress);

      // Initialize balance change for this token if needed
      if (!balanceChanges.has(tokenAddress)) {
        balanceChanges.set(tokenAddress, 0n);
      }

      const currentChange = balanceChanges.get(tokenAddress)!;

      // If transfer TO TOKEN_JAR, add to balance
      if (to.toLowerCase() === TOKEN_JAR.toLowerCase()) {
        balanceChanges.set(tokenAddress, currentChange + value);
      }

      // If transfer FROM TOKEN_JAR, subtract from balance
      if (from.toLowerCase() === TOKEN_JAR.toLowerCase()) {
        balanceChanges.set(tokenAddress, currentChange - value);
      }
    }

    // If this is the first sync, fetch baseline balances for all tokens
    if (shouldFetchBaseline && baselineBlock) {
      console.log(`Fetching baseline balances for ${tokensToFetch.size} tokens at block ${baselineBlock}...`);
      for (const tokenAddress of tokensToFetch) {
        try {
          await this.fetchActualBalance(tokenAddress, baselineBlock);
        } catch (error) {
          console.error(`Error fetching baseline for ${tokenAddress}: `, error);
        }
      }
    }

    // Fetch token metadata for all tokens async
    await Promise.all([...tokensToFetch].map(async (tokenAddress) => {
      try {
        await this.ensureTokenMetadata(tokenAddress);
      } catch (error) {
        console.error(`Error fetching metadata for ${tokenAddress}: `, error);
      }
    }));

    // Apply balance changes to database
    for (const [tokenAddress, balanceChange] of balanceChanges.entries()) {
      try {
        // Get current balance from DB
        const currentBalance = this.db.getBalance(tokenAddress);
        const currentAmount = currentBalance ? BigInt(currentBalance.balance) : 0n;

        // Apply the change
        const newBalance = currentAmount + balanceChange;

        // Update in database
        this.db.upsertBalance(tokenAddress, newBalance, latestBlock);
      } catch (error) {
        console.error(`Error updating balance for token ${tokenAddress}: `, error);
      }
    }
  }


  private async updateLPTokenUnderlyingAmounts(tokens: string[]) {
    const tokenInfos = this.db.getAllTokensMap();
    const balances = this.db.getAllBalancesMap();

    const updateStartTime = Date.now();
    await Promise.all(
      tokens.map(async (tokenAddr) => {
        const token = tokenInfos.get(tokenAddr);
        if (!token) return;
        if (!token.is_lp_token) return;
        if (!token.token0 || !token.token1) return;
        const balance = balances.get(token.address as Address);
        if (!balance) return;
        const balanceAmount = BigInt(balance.balance);

        const lpContract = getERC20Contract(token.address as Address, this.client);
        const token0Contract = getERC20Contract(token.token0 as Address, this.client);
        const token1Contract = getERC20Contract(token.token1 as Address, this.client);

        const [totalSupply, reserve0, reserve1] = await Promise.all([
          lpContract.read.totalSupply(),
          token0Contract.read.balanceOf([token.address as Address]),
          token1Contract.read.balanceOf([token.address as Address]),
        ]);

        // Calculate underlying amounts
        const amount0 = (balanceAmount * (reserve0 as bigint)) / (totalSupply as bigint);
        const amount1 = (balanceAmount * (reserve1 as bigint)) / (totalSupply as bigint);

        this.db.upsertToken({
          address: token.address,
          name: token.name,
          symbol: token.symbol,
          decimals: token.decimals,
          is_lp_token: Boolean(token.is_lp_token),
          token0: token.token0?.toLowerCase() || undefined,
          token1: token.token1?.toLowerCase() || undefined,
          amount0: amount0.toString(),
          amount1: amount1.toString()
        })
      })
    )
    const updateEndTime = Date.now();
    const updateDuration = updateEndTime - updateStartTime;
    console.log(`Updated LP token underlying balances in ${updateDuration}ms`);
  }


  private async processPoolCreatedLogs(logs: PoolCreatedLog[]) {
    const tokenMetadataPromises = [];

    for (const log of logs) {
      if (!log.args) continue;
      const { token0, token1, fee, pool } = log.args;

      // Store pool info
      this.db.upsertV3Pool({
        address: pool as Address,
        token0: token0 as Address,
        token1: token1 as Address,
        fee: fee as number,
        uncollectedFee0: 0n,
        uncollectedFee1: 0n,
        lastCheckedBlock: log.blockNumber,
      });

      tokenMetadataPromises.push(this.ensureTokenMetadata(token0));
      tokenMetadataPromises.push(this.ensureTokenMetadata(token1));
    }

    await Promise.all(tokenMetadataPromises);
  }

  /**
   * Ensure token metadata exists in database (fetch if needed)
   */
  private async ensureTokenMetadata(tokenAddress: Address | undefined) {
    if (typeof tokenAddress === 'undefined') {
      return;
    }

    // Check if we already have metadata
    const tokenInfo = this.db.getToken(tokenAddress);
    if (tokenInfo) {
      return;
    }

    try {
      const contract = getERC20Contract(tokenAddress, this.client);

      const [name, symbol, decimals] = await Promise.all([
        contract.read.name().catch(() => 'Unknown Token'),
        contract.read.symbol().catch(() => 'UNKNOWN'),
        contract.read.decimals().catch(() => 18),
      ]);

      // Check if it's a Uniswap V2 LP token by name/symbol
      const nameStr = (name as string).toLowerCase();
      const symbolStr = (symbol as string).toLowerCase();

      const isLPToken =
        nameStr.includes('uniswap v2') ||
        nameStr.includes('uni-v2') ||
        symbolStr.includes('uni-v2') ||
        symbolStr.includes('univ2');

      let token0: Address | undefined;
      let token1: Address | undefined;

      // If it's an LP token, fetch token0 and token1
      if (isLPToken) {
        try {
          const lpContract = getERC20Contract(tokenAddress, this.client);
          [token0, token1] = await Promise.all([
            lpContract.read.token0().catch(() => undefined),
            lpContract.read.token1().catch(() => undefined)
          ]);
        } catch {
          // Failed to get underlying tokens
        }
      }

      this.db.upsertToken({
        address: tokenAddress,
        name,
        symbol: symbol as string,
        decimals: decimals as number,
        is_lp_token: isLPToken,
        token0,
        token1,
      });
    } catch (error) {
      console.error(`Error fetching token metadata for ${tokenAddress}: `, error);
      // Store with minimal info
      this.db.upsertToken({
        address: tokenAddress,
        name: "Unknown Token",
        symbol: 'UNKNOWN',
        decimals: 18,
        is_lp_token: false,
      });
    }
  }

  /**
   * Fetch actual balance from chain (used for initial sync and verification)
   */
  private async fetchActualBalance(tokenAddress: Address, blockNumber: bigint) {
    try {
      await this.ensureTokenMetadata(tokenAddress);

      const contract = getERC20Contract(tokenAddress, this.client);
      const balance = await contract.read.balanceOf([TOKEN_JAR as Address]);

      this.db.upsertBalance(tokenAddress, balance as bigint, blockNumber);
    } catch (error) {
      console.error(`Error fetching balance for ${tokenAddress}: `, error);
    }
  }

  private async syncV3Pools(fromBlock: bigint, toBlock: bigint) {
    const touchedPools: string[] = [];

    // Get PoolCreated events from Uniswap V3 Factory
    const chunkSize = 50000n;
    let currentFrom = fromBlock;

    while (currentFrom <= toBlock) {
      const currentTo = currentFrom + chunkSize - 1n > toBlock ? toBlock : currentFrom + chunkSize - 1n;

      const logsFetchStartTime = Date.now();
      const v3PoolCreatedLogs = await
        this.client.getLogs({
          address: UNISWAP_V3_FACTORY,
          event: POOL_CREATED_EVENT,
          fromBlock: currentFrom,
          toBlock: currentTo,
        });

      const logsFetchEndTime = Date.now();
      const logsFetchDuration = logsFetchEndTime - logsFetchStartTime;

      const logsProcessStartTime = Date.now();
      const poolCreatedLogs = this.parsePoolCreatedLogs(v3PoolCreatedLogs);
      await this.processPoolCreatedLogs(poolCreatedLogs);
      const logsProcessEndTime = Date.now();
      const logsProcessDuration = logsProcessEndTime - logsProcessStartTime;

      for (const log of poolCreatedLogs) {
        if (!touchedPools.includes(log.args.pool.toLowerCase())) {
          touchedPools.push(log.args.pool.toLowerCase())
        }
      }

      this.db.setSyncState('v3_pools', currentTo);

      console.log(`Synced V3 pools: blocks ${currentFrom} - ${currentTo} (${v3PoolCreatedLogs.length} pools) | Fetching logs took ${logsFetchDuration} ms | Processing logs took ${logsProcessDuration} ms`);
      currentFrom = currentTo + 1n;
    }

    const poolsToUpdateFeesFor: V3PoolRow[] = [];
    const allPools = this.db.getAllV3PoolsMap();
    for (const pool of touchedPools) {
      const poolRow = allPools.get(pool.toLowerCase());
      if (poolRow) {
        poolsToUpdateFeesFor.push(poolRow);
      }
    }

    return poolsToUpdateFeesFor;
  }

  private async updateV3PoolFees(pools: V3PoolRow[]) {
    const currentBlock = await this.client.getBlockNumber();

    console.log(`Updating fees for ${pools.length} V3 pools...`);

    const updateFeesTimeStart = Date.now();
    const chunkedPools = chunkArray(pools, 500);
    for (const chunk of chunkedPools) {
      const updatePromises = chunk.map(pool => this.updateSingleV3PoolFees(pool, currentBlock));
      await Promise.all(updatePromises);
    }
    const updateFeeTimeEnd = Date.now();
    const updateFeeDuration = updateFeeTimeEnd - updateFeesTimeStart;

    console.log(`V3 pool fees updated in ${updateFeeDuration} ms`);
  }

  private async updateSingleV3PoolFees(pool: V3PoolRow, currentBlock: bigint) {
    try {
      const poolContract = getUniV3PoolContract(pool.address as Address, this.client);
      const [token0Fees, token1Fees] = await poolContract.read.protocolFees();
      this.db.upsertV3Pool({
        address: pool.address as Address,
        token0: pool.token0 as Address,
        token1: pool.token1 as Address,
        fee: pool.fee,
        uncollectedFee0: token0Fees,
        uncollectedFee1: token1Fees,
        lastCheckedBlock: currentBlock,
      });
    } catch (error) {
      console.error(`Error updating fees for pool ${pool.address}: ${error} `);
    }
  }
}
