# UniBurner - Uniswap Firepit Arbitrage Searcher

MEV searcher that monitors Uniswap Firepit contract for arbitrage opportunities.

## Quick Start

### 1. Install dependencies

```bash
bun install
```

### 2. Configure environment

```bash
cp .env.example .env
# Edit .env with your RPC URL
```

Required for dry-run:
- `RPC_URL` - Ethereum mainnet RPC endpoint
- `WS_RPC_URL` - WebSocket endpoint (optional but recommended)

Additional for live mode:
- `PRIVATE_KEY` - Execution wallet private key
- `ARBITRAGE_CONTRACT` - Deployed contract address

### 3. Run in dry-run mode

```bash
bun index.ts --dry-run
```

## CLI Usage

```bash
# Dry run with default settings (100 UNI min profit)
bun index.ts --dry-run

# Dry run with custom min profit
bun index.ts --dry-run --min-profit 50

# Live mode (requires PRIVATE_KEY and ARBITRAGE_CONTRACT)
bun index.ts --min-profit 200

# Show help
bun index.ts --help
```

## Options

```
-m, --min-profit <UNI>    Min profit threshold in UNI (default: 100)
--db-path <path>          SQLite database path (default: ./uniburner.db)
-d, --dry-run             Simulate only, don't execute
-h, --help                Show help
```

## How It Works

1. **Indexer**: Monitors TOKEN_JAR transfers + V3 fees via WebSocket
2. **Detector**: Finds when top 20 tokens > threshold
3. **Simulator**: Calculates profit after flash loan + gas costs
4. **Executor**: Submits via Flashbots if profitable

## Environment Variables

```bash
# Required
RPC_URL=https://eth-mainnet.g.alchemy.com/v2/YOUR_KEY

# Recommended
WS_RPC_URL=wss://eth-mainnet.g.alchemy.com/v2/YOUR_KEY

# For live execution
PRIVATE_KEY=0x...
ARBITRAGE_CONTRACT=0x...

# Optional
FLASHBOTS_RELAY_URL=https://relay.flashbots.net
MIN_PROFIT_UNI=100
DB_PATH=./uniburner.db
```

## First Run

Initial sync indexes:
- TOKEN_JAR transfers (last 10k blocks)
- V3 pools (since merge ~block 17000000)

This takes a few minutes. Subsequent runs are instant.

## Example Output

```
🔥 UniBurner - Uniswap Firepit Arbitrage Searcher
==================================================
Mode: DRY RUN (simulation only)
Min Profit: 100 UNI
==================================================

Starting indexer...
Syncing TOKEN_JAR transfers from block 21234567 to 21244567
Initial sync complete

Starting opportunity detector...
✅ UniBurner is running! Monitoring for opportunities...

🔥 OPPORTUNITY FOUND!
  Total value: 4200 UNI
  Threshold: 4000 UNI
  Tokens: 15

--- Simulating Arbitrage Transaction ---
Net profit: 121.4 UNI
Profitable: ✅ YES

📝 Dry run mode - skipping execution
```

## Before Live Mode

1. Deploy arbitrage contract (see `contracts/`)
2. Test thoroughly in dry-run
3. Start with high min-profit (200+ UNI)
4. Monitor first few executions closely

## Safety

- ✅ Always test dry-run first
- ✅ Use Flashbots (no frontrunning)
- ✅ Start with conservative min-profit
- ⚠️ Competition from other searchers
- ⚠️ Gas costs can be high

## License

MIT
