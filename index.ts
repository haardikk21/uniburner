#!/usr/bin/env bun

import { parseArgs } from 'util';
import { createClient } from './src/contracts';
import { UniBurnerDB } from './src/db/schema';
import { Indexer } from './src/indexer';
import { PricingEngine } from './src/pricing';
import { OpportunityDetector, type ExecuteParams } from './src/detector';
import { TransactionSimulator } from './src/simulator';
import { FlashbotsExecutor, type ExecutionConfig } from './src/executor';
import { DEFAULT_MIN_PROFIT_UNI } from './src/constants';
import type { ArbitrageOpportunity } from './src/types';

// Parse command line arguments
const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    'min-profit': {
      type: 'string',
      short: 'm',
      default: process.env.MIN_PROFIT_UNI || DEFAULT_MIN_PROFIT_UNI.toString(),
    },
    'db-path': {
      type: 'string',
      default: process.env.DB_PATH || './uniburner.db',
    },
    'dry-run': {
      type: 'boolean',
      short: 'd',
      default: false,
    },
    help: {
      type: 'boolean',
      short: 'h',
      default: false,
    },
  },
  strict: true,
  allowPositionals: false,
});

// Show help
if (values.help) {
  console.log(`
UniBurner - Uniswap Firepit Arbitrage Searcher

Usage: bun index.ts [options]

Options:
  -m, --min-profit <UNI>    Minimum profit threshold in UNI (default: 100)
  --db-path <path>          Path to SQLite database file (default: ./uniburner.db)
  -d, --dry-run             Simulate only, don't execute (default: false)
  -h, --help                Show this help message

Environment Variables:
  RPC_URL                   Ethereum mainnet RPC URL (required)
  WS_RPC_URL                Ethereum mainnet WebSocket RPC URL (optional, for real-time sync)
  PRIVATE_KEY               Private key for execution wallet (required unless --dry-run)
  ARBITRAGE_CONTRACT        Deployed arbitrage contract address (required unless --dry-run)
  FLASHBOTS_RELAY_URL       Flashbots relay URL (default: https://relay.flashbots.net)
  MIN_PROFIT_UNI            Minimum profit in UNI (can be overridden with --min-profit)
  DB_PATH                   Database path (can be overridden with --db-path)

Examples:
  # Run in dry-run mode to test without executing
  bun index.ts --dry-run --min-profit 50

  # Run with custom min profit
  bun index.ts --min-profit 200

  # Run with custom database path
  bun index.ts --db-path /data/uniburner.db
`);
  process.exit(0);
}

// Load environment variables
const RPC_URL = process.env.RPC_URL;
const WS_RPC_URL = process.env.WS_RPC_URL;
const PRIVATE_KEY = process.env.PRIVATE_KEY;
const ARBITRAGE_CONTRACT = process.env.ARBITRAGE_CONTRACT;
const FLASHBOTS_RELAY_URL = process.env.FLASHBOTS_RELAY_URL || 'https://relay.flashbots.net';

// Validate required env vars
if (!RPC_URL) {
  console.error('Error: RPC_URL environment variable is required');
  process.exit(1);
}

if (!WS_RPC_URL) {
  console.error('Error: WS_RPC_URL environment variable is required');
  process.exit(1);
}

if (!values['dry-run']) {
  if (!PRIVATE_KEY) {
    console.error('Error: PRIVATE_KEY environment variable is required (unless using --dry-run)');
    process.exit(1);
  }

  if (!ARBITRAGE_CONTRACT) {
    console.error('Error: ARBITRAGE_CONTRACT environment variable is required (unless using --dry-run)');
    process.exit(1);
  }
}

// Parse min profit
const minProfitUNI = BigInt(values['min-profit'] || '100') * 10n ** 18n; // Convert to wei

console.log('🔥 UniBurner - Uniswap Firepit Arbitrage Searcher');
console.log('='.repeat(50));
console.log(`Mode: ${values['dry-run'] ? 'DRY RUN (simulation only)' : 'LIVE'}`);
console.log(`Min Profit: ${minProfitUNI / 10n ** 18n} UNI`);
console.log(`Database: ${values['db-path']}`);
console.log(`RPC: ${RPC_URL}`);
console.log(`WebSocket: ${WS_RPC_URL}`);
console.log('='.repeat(50));
console.log();

// Initialize components
const client = createClient(RPC_URL);
const db = new UniBurnerDB(values['db-path'] as string);
const pricing = new PricingEngine(client, db);
const indexer = new Indexer(client, db, pricing, WS_RPC_URL);


const executionConfig: ExecutionConfig = {
  rpcUrl: RPC_URL,
  privateKey: PRIVATE_KEY! as `0x${string}`,
  arbitrageContract: ARBITRAGE_CONTRACT! as `0x${string}`,
  flashbotsRelayUrl: FLASHBOTS_RELAY_URL,
  maxBlocksToWait: 3,
};

const executor = new FlashbotsExecutor(client, db, executionConfig);
await executor.init();

// Opportunity handler
const handleOpportunity = async (params: ExecuteParams) => {
  console.log('\n🎯 Opportunity detected! Running simulation...');

  try {
    // Execute via Flashbots
    console.log('\n🚀 Executing via Flashbots...');
    const executionResult = await executor!.execute(params);

    if (executionResult.success) {
      console.log('✅ Execution successful!');
      console.log(`   TX Hash: ${executionResult.txHash}`);
      console.log(`   Profit: ${executionResult.profitUNI} UNI`);
      console.log(`   Gas Used: ${executionResult.gasUsed}`);

      // Mark opportunity as executed in DB
      // TODO: Get opportunity ID and update
    } else {
      console.error(`❌ Execution failed: ${executionResult.error}`);
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('Error handling opportunity:', errorMessage, error);
  }
};

// Create opportunity detector
const detector = new OpportunityDetector(client, db, pricing, handleOpportunity);

// Graceful shutdown
const shutdown = async () => {
  console.log('\n\nShutting down gracefully...');
  indexer.stop();
  detector.stop();
  db.close();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// Start the bot
async function main() {
  console.log('Starting indexer...');
  await indexer.start();

  console.log('\nStarting opportunity detector...');
  await detector.start();

  console.log('\n✅ UniBurner is running! Monitoring for opportunities...\n');
}

main().catch((error) => {
  const errorMessage = error instanceof Error ? error.message : 'Unknown error';
  console.error('Fatal error:', errorMessage, error);
  process.exit(1);
});
