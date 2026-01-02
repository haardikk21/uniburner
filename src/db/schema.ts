import { Database } from 'bun:sqlite';
import type { Address } from 'viem';

export interface TokenRow {
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  is_lp_token: number; // SQLite doesn't have boolean
  token0: string | null;
  token1: string | null;
  amount0: string | null;
  amount1: string | null;
  last_updated: number;
}

export interface BalanceRow {
  token: string;
  balance: string; // Store as string to preserve precision
  block_number: number;
  timestamp: number;
}

export interface V3PoolRow {
  address: string;
  token0: string;
  token1: string;
  fee: number;
  uncollected_fee0: string;
  uncollected_fee1: string;
  last_checked_block: number;
  timestamp: number;
}

export interface OpportunityRow {
  id: number;
  total_value_uni: string;
  threshold: string;
  token_count: number;
  estimated_profit: string | null;
  executed: number;
  tx_hash: string | null;
  actual_profit: string | null;
  timestamp: number;
}

export interface OpportunityTokenRow {
  opportunity_id: number;
  token: string;
  balance: string;
  value_in_uni: string;
  is_lp_token: number;
  needs_collection: number;
  pool_address: string | null;
}

export interface TokenSpotPriceRow {
  token: string;
  uni_per_unit: string; // JSBI BigInt as string
  last_updated: number;
}

export class UniBurnerDB {
  private db: Database;

  constructor(dbPath: string = './uniburner.db') {
    this.db = new Database(dbPath, { create: true });
    this.init();
  }

  private init() {
    // Enable WAL mode for better concurrency
    this.db.run('PRAGMA journal_mode = WAL');
    this.db.run('PRAGMA synchronous = NORMAL');

    // Create tokens table
    this.db.run(`
      CREATE TABLE IF NOT EXISTS tokens (
        address TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        symbol TEXT NOT NULL,
        decimals INTEGER NOT NULL,
        is_lp_token INTEGER NOT NULL DEFAULT 0,
        token0 TEXT,
        token1 TEXT,
        amount0 TEXT,
        amount1 TEXT,
        last_updated INTEGER NOT NULL
      )
    `);

    // Create balances table (current TOKEN_JAR balances)
    this.db.run(`
      CREATE TABLE IF NOT EXISTS balances (
        token TEXT PRIMARY KEY,
        balance TEXT NOT NULL,
        block_number INTEGER NOT NULL,
        timestamp INTEGER NOT NULL,
        FOREIGN KEY (token) REFERENCES tokens(address)
      )
    `);

    // Create v3_pools table
    this.db.run(`
      CREATE TABLE IF NOT EXISTS v3_pools (
        address TEXT PRIMARY KEY,
        token0 TEXT NOT NULL,
        token1 TEXT NOT NULL,
        fee INTEGER NOT NULL,
        uncollected_fee0 TEXT NOT NULL DEFAULT '0',
        uncollected_fee1 TEXT NOT NULL DEFAULT '0',
        last_checked_block INTEGER NOT NULL,
        timestamp INTEGER NOT NULL,
        FOREIGN KEY (token0) REFERENCES tokens(address),
        FOREIGN KEY (token1) REFERENCES tokens(address)
      )
    `);

    // Create opportunities table
    this.db.run(`
      CREATE TABLE IF NOT EXISTS opportunities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        total_value_uni TEXT NOT NULL,
        threshold TEXT NOT NULL,
        token_count INTEGER NOT NULL,
        estimated_profit TEXT,
        executed INTEGER NOT NULL DEFAULT 0,
        tx_hash TEXT,
        actual_profit TEXT,
        timestamp INTEGER NOT NULL
      )
    `);

    // Create opportunity_tokens junction table
    this.db.run(`
      CREATE TABLE IF NOT EXISTS opportunity_tokens (
        opportunity_id INTEGER NOT NULL,
        token TEXT NOT NULL,
        balance TEXT NOT NULL,
        value_in_uni TEXT NOT NULL,
        is_lp_token INTEGER NOT NULL DEFAULT 0,
        needs_collection INTEGER NOT NULL DEFAULT 0,
        pool_address TEXT,
        PRIMARY KEY (opportunity_id, token),
        FOREIGN KEY (opportunity_id) REFERENCES opportunities(id),
        FOREIGN KEY (token) REFERENCES tokens(address)
      )
    `);

    // Create sync_state table to track indexing progress
    this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_state (
        key TEXT PRIMARY KEY,
        block_number INTEGER NOT NULL,
        timestamp INTEGER NOT NULL
      )
    `);

    // Create token_spot_prices table
    this.db.run(`
      CREATE TABLE IF NOT EXISTS token_spot_prices (
        token TEXT PRIMARY KEY,
        uni_per_unit TEXT NOT NULL,
        last_updated INTEGER NOT NULL,
        FOREIGN KEY (token) REFERENCES tokens(address)
      )
    `);

    // Create indexes
    this.db.run('CREATE INDEX IF NOT EXISTS idx_balances_block ON balances(block_number)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_v3_pools_tokens ON v3_pools(token0, token1)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_opportunities_timestamp ON opportunities(timestamp DESC)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_opportunities_executed ON opportunities(executed, timestamp DESC)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_token_spot_prices_updated ON token_spot_prices(last_updated DESC)');
  }

  // Token operations
  upsertToken(token: {
    address: string;
    name: string;
    symbol: string;
    decimals: number;
    is_lp_token: boolean;
    token0?: string;
    token1?: string;
    amount0?: string;
    amount1?: string;
  }) {
    const stmt = this.db.prepare(`
      INSERT INTO tokens (address, name, symbol, decimals, is_lp_token, token0, token1, amount0, amount1, last_updated)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(address) DO UPDATE SET
        name = excluded.name,
        symbol = excluded.symbol,
        decimals = excluded.decimals,
        is_lp_token = excluded.is_lp_token,
        token0 = excluded.token0,
        token1 = excluded.token1,
        amount0 = excluded.amount0,
        amount1 = excluded.amount1,
        last_updated = excluded.last_updated
    `);

    stmt.run(
      token.address.toLowerCase(),
      token.name,
      token.symbol,
      token.decimals,
      token.is_lp_token ? 1 : 0,
      token.token0?.toLowerCase() || null,
      token.token1?.toLowerCase() || null,
      token.amount0 || null,
      token.amount1 || null,
      Date.now()
    );
  }

  getToken(address: Address): TokenRow | null {
    const stmt = this.db.prepare('SELECT * FROM tokens WHERE address = ?');
    return stmt.get(address.toLowerCase()) as TokenRow | null;
  }

  getAllTokens(): TokenRow[] {
    const stmt = this.db.prepare('SELECT * FROM tokens');
    return stmt.all() as TokenRow[];
  }

  getAllTokensMap(): Map<string, TokenRow> {
    const tokens = this.getAllTokens();
    const tokensMap = new Map<string, TokenRow>();
    tokens.forEach(token => tokensMap.set(token.address.toLowerCase(), token));
    return tokensMap;
  }

  // Balance operations
  upsertBalance(token: Address, balance: bigint, blockNumber: bigint) {
    const stmt = this.db.prepare(`
      INSERT INTO balances (token, balance, block_number, timestamp)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(token) DO UPDATE SET
        balance = excluded.balance,
        block_number = excluded.block_number,
        timestamp = excluded.timestamp
    `);

    stmt.run(
      token.toLowerCase(),
      balance.toString(),
      Number(blockNumber),
      Date.now()
    );
  }

  getBalance(token: Address): BalanceRow | null {
    const stmt = this.db.prepare('SELECT * FROM balances WHERE token = ?');
    return stmt.get(token.toLowerCase()) as BalanceRow | null;
  }

  getAllBalances(): BalanceRow[] {
    const stmt = this.db.prepare('SELECT * FROM balances WHERE balance != "0" ORDER BY token');
    return stmt.all() as BalanceRow[];
  }

  getAllBalancesMap(): Map<string, BalanceRow> {
    const stmt = this.db.prepare('SELECT * FROM balances WHERE balance != "0" ORDER BY token');
    const balances = stmt.all() as BalanceRow[];
    return new Map(balances.map(balance => [balance.token, balance]));
  }

  // V3 Pool operations
  upsertV3Pool(pool: {
    address: Address;
    token0: Address;
    token1: Address;
    fee: number;
    uncollectedFee0: bigint;
    uncollectedFee1: bigint;
    lastCheckedBlock: bigint;
  }) {
    const stmt = this.db.prepare(`
      INSERT INTO v3_pools (address, token0, token1, fee, uncollected_fee0, uncollected_fee1, last_checked_block, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(address) DO UPDATE SET
        uncollected_fee0 = excluded.uncollected_fee0,
        uncollected_fee1 = excluded.uncollected_fee1,
        last_checked_block = excluded.last_checked_block,
        timestamp = excluded.timestamp
    `);

    stmt.run(
      pool.address.toLowerCase(),
      pool.token0.toLowerCase(),
      pool.token1.toLowerCase(),
      pool.fee,
      pool.uncollectedFee0.toString(),
      pool.uncollectedFee1.toString(),
      Number(pool.lastCheckedBlock),
      Date.now()
    );
  }

  getV3Pool(address: Address): V3PoolRow | null {
    const stmt = this.db.prepare('SELECT * FROM v3_pools WHERE address = ?');
    return stmt.get(address.toLowerCase()) as V3PoolRow | null;
  }

  getV3PoolsForPair(tokenA: Address, tokenB: Address): V3PoolRow[] {
    const stmt = this.db.prepare('SELECT * FROM v3_pools WHERE token0 = ? AND token1 = ?');
    let optionOne = stmt.all(tokenA.toLowerCase(), tokenB.toLowerCase()) as V3PoolRow[] | null;

    const stmt2 = this.db.prepare('SELECT * FROM v3_pools WHERE token0 = ? AND token1 = ?');
    let optionTwo = stmt2.all(tokenB.toLowerCase(), tokenA.toLowerCase()) as V3PoolRow[] | null;
    const v3Pools: V3PoolRow[] = [];
    if (Array.isArray(optionOne)) {
      v3Pools.push(...optionOne)
    }
    if (Array.isArray(optionTwo)) {
      v3Pools.push(...optionTwo)
    }
    return v3Pools;
  }

  getAllV3Pools(): V3PoolRow[] {
    const stmt = this.db.prepare('SELECT * FROM v3_pools');
    return stmt.all() as V3PoolRow[];
  }

  getAllV3PoolsMap(): Map<string, V3PoolRow> {
    const allV3Pools = this.getAllV3Pools();
    const allV3PoolsMap = new Map();
    for (const pool of allV3Pools) {
      allV3PoolsMap.set(pool.address.toLowerCase(), pool);
    }
    return allV3PoolsMap;
  }

  // Opportunity operations
  insertOpportunity(opportunity: {
    totalValueUNI: bigint;
    threshold: bigint;
    tokenCount: number;
    estimatedProfit?: bigint;
  }): number {
    const stmt = this.db.prepare(`
      INSERT INTO opportunities (total_value_uni, threshold, token_count, estimated_profit, timestamp)
      VALUES (?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
      opportunity.totalValueUNI.toString(),
      opportunity.threshold.toString(),
      opportunity.tokenCount,
      opportunity.estimatedProfit?.toString() || null,
      Date.now()
    );

    return Number(result.lastInsertRowid);
  }

  insertOpportunityToken(oppId: number, token: {
    token: Address;
    balance: bigint;
    valueInUNI: bigint;
    isLPToken: boolean;
    needsCollection?: boolean;
    poolAddress?: Address;
  }) {
    const stmt = this.db.prepare(`
      INSERT INTO opportunity_tokens (opportunity_id, token, balance, value_in_uni, is_lp_token, needs_collection, pool_address)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      oppId,
      token.token.toLowerCase(),
      token.balance.toString(),
      token.valueInUNI.toString(),
      token.isLPToken ? 1 : 0,
      token.needsCollection ? 1 : 0,
      token.poolAddress?.toLowerCase() || null
    );
  }

  markOpportunityExecuted(oppId: number, txHash: string, actualProfit: bigint) {
    const stmt = this.db.prepare(`
      UPDATE opportunities
      SET executed = 1, tx_hash = ?, actual_profit = ?
      WHERE id = ?
    `);

    stmt.run(txHash, actualProfit.toString(), oppId);
  }

  getRecentOpportunities(limit: number = 10): OpportunityRow[] {
    const stmt = this.db.prepare(`
      SELECT * FROM opportunities
      ORDER BY timestamp DESC
      LIMIT ?
    `);

    return stmt.all(limit) as OpportunityRow[];
  }

  // Sync state operations
  getSyncState(key: string): { block_number: number; timestamp: number } | null {
    const stmt = this.db.prepare('SELECT block_number, timestamp FROM sync_state WHERE key = ?');
    return stmt.get(key) as { block_number: number; timestamp: number } | null;
  }

  setSyncState(key: string, blockNumber: bigint) {
    const stmt = this.db.prepare(`
      INSERT INTO sync_state (key, block_number, timestamp)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        block_number = excluded.block_number,
        timestamp = excluded.timestamp
    `);

    stmt.run(key, Number(blockNumber), Date.now());
  }

  // Token spot price operations
  upsertTokenSpotPrice(token: Address, uniPerUnit: string, lastUpdated?: number) {
    const tokenInfo = this.getToken(token);
    if (!tokenInfo) return;

    const stmt = this.db.prepare(`
      INSERT INTO token_spot_prices (token, uni_per_unit, last_updated)
      VALUES (?, ?, ?)
      ON CONFLICT(token) DO UPDATE SET
        uni_per_unit = excluded.uni_per_unit,
        last_updated = excluded.last_updated
    `);

    stmt.run(
      token.toLowerCase(),
      uniPerUnit,
      lastUpdated ?? Date.now(),
    );
  }

  getTokenSpotPrice(token: Address): TokenSpotPriceRow | null {
    const stmt = this.db.prepare('SELECT * FROM token_spot_prices WHERE token = ?');
    return stmt.get(token.toLowerCase()) as TokenSpotPriceRow | null;
  }

  getAllTokenSpotPrices(): TokenSpotPriceRow[] {
    const stmt = this.db.prepare('SELECT * FROM token_spot_prices ORDER BY last_updated DESC');
    return stmt.all() as TokenSpotPriceRow[];
  }

  getAllTokenSpotPricesMap(): Map<string, TokenSpotPriceRow> {
    const stmt = this.db.prepare('SELECT * FROM token_spot_prices ORDER BY last_updated DESC');
    const rows = stmt.all() as TokenSpotPriceRow[];
    return new Map(rows.map(row => [row.token, row]));
  }

  close() {
    this.db.close();
  }
}
