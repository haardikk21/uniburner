import type { PublicClient, WalletClient, Address, Hex } from 'viem';
import { createWalletClient, encodeFunctionData, getContractError, http, parseEther, publicActions } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { mainnet } from 'viem/chains';
import { FlashbotsBundleProvider } from '@flashbots/ethers-provider-bundle';
import { ethers } from 'ethers';
import { UniBurnerDB } from '../db/schema';
import type { ExecuteParams } from '../detector';
import { uniburnerAbi } from '../abis/uniburner';
import type { TransactionRequest } from 'ethers';

export interface ExecutionConfig {
  rpcUrl: string;
  privateKey: Hex;
  arbitrageContract: Address;
  flashbotsRelayUrl: string;
  maxBlocksToWait: number;
}

export interface ExecutionResult {
  success: boolean;
  txHash?: Hex;
  profitUNI?: bigint;
  gasUsed?: bigint;
  error?: string;
  bundleHash?: string;
}

export class FlashbotsExecutor {
  private client: PublicClient;
  private walletClient: WalletClient;
  private db: UniBurnerDB;
  private config: ExecutionConfig;
  private flashbotsProvider: FlashbotsBundleProvider | null = null;

  constructor(
    client: PublicClient,
    db: UniBurnerDB,
    config: ExecutionConfig
  ) {
    this.client = client;
    this.db = db;
    this.config = config;

    // Create wallet client
    const account = privateKeyToAccount(config.privateKey);
    this.walletClient = createWalletClient({
      account,
      chain: mainnet,
      transport: http(),
    }).extend(publicActions)
  }

  async init() {
    // Initialize Flashbots provider
    const ethersProvider = new ethers.JsonRpcProvider(this.config.rpcUrl);

    const authSigner = new ethers.Wallet(
      this.config.privateKey,
      ethersProvider
    );

    this.flashbotsProvider = await FlashbotsBundleProvider.create(
      ethersProvider,
      authSigner,
      this.config.flashbotsRelayUrl
    );

    console.log('Flashbots executor initialized');
  }

  stringifiedParams(params: ExecuteParams) {
    return JSON.stringify({
      lpTokens: params.lpTokens,
      assetsToRelease: params.assetsToRelease,
      v3Collections: params.v3Collections.map((c) => ({
        pool: c.pool,
        amount0Requested: c.amount0Requested.toString(),
        amount1Requested: c.amount1Requested.toString()
      })),
      swaps: params.swaps,
      minProfit: params.minProfit.toString()
    }, null, 2);
  }

  /**
   * Execute arbitrage via Flashbots
   */
  async execute(params: ExecuteParams): Promise<ExecutionResult> {
    if (!this.flashbotsProvider) {
      throw new Error('Flashbots provider not initialized');
    }

    try {
      // Build transaction calldata
      const txRequest: TransactionRequest = {
        to: this.config.arbitrageContract,
        from: this.walletClient.account!.address,
        data: encodeFunctionData({
          abi: uniburnerAbi,
          functionName: "executeArbitrage",
          args: [params]
        }),
        value: 0,
        chainId: 1,
      }

      try {
        const preparedTxn = await this.walletClient.prepareTransactionRequest({
          account: this.walletClient.account!,
          to: this.config.arbitrageContract,
          data: encodeFunctionData({
            abi: uniburnerAbi,
            functionName: "executeArbitrage",
            args: [params]
          }),
          chain: mainnet,
        });
        const signedTx = await this.walletClient.signTransaction(preparedTxn);

        const currentBlock = await this.client.getBlockNumber();
        const targetBlock = currentBlock + 1n;

        console.log(`Target block: ${targetBlock}`);
        console.log(`Simulating bundle via Flashbots...`);

        // Create bundle
        const signedBundle = await this.flashbotsProvider.signBundle([
          {
            signedTransaction: signedTx,
          }
        ]);

        const bundleSubmission = await this.flashbotsProvider.sendRawBundle(signedBundle, Number(targetBlock));
        console.log(`Bundle submitted: ${JSON.stringify(bundleSubmission)}`);
        const result = await this.waitForInclusion(bundleSubmission, targetBlock, this.config.maxBlocksToWait)
        return result;
      } catch (error) {
        const e = error as Error;
        if (e.message.includes("NEP")) {
          return {
            success: false,
            error: "Not enough profit"
          }
        }
      }
    } catch (error) {
      console.error('Execution error:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      return {
        success: false,
        error: errorMessage,
      };
    }
  }



  /**
   * Wait for bundle inclusion
   */
  private async waitForInclusion(
    bundleSubmission: Awaited<ReturnType<FlashbotsBundleProvider['sendRawBundle']>>,
    targetBlock: bigint,
    maxBlocksToWait: number
  ): Promise<ExecutionResult> {
    console.log(`Waiting for inclusion (max ${maxBlocksToWait} blocks)...`);

    for (let i = 0; i < maxBlocksToWait; i++) {
      const currentBlock = await this.client.getBlockNumber();

      if (currentBlock < targetBlock + BigInt(i)) {
        // Wait for next block
        await new Promise((resolve) => setTimeout(resolve, 12000));
        continue;
      }

      // Check bundle status
      // Note: Flashbots API for checking bundle status varies by version
      // This is a simplified implementation that needs to be adapted based on the actual Flashbots SDK version
      try {
        // @ts-ignore - Flashbots types are incomplete
        const resolution = await bundleSubmission.wait();

        if (resolution === 0) {
          console.log('Bundle included!');
          return {
            success: true,
            txHash: '0x' as Hex,
            profitUNI: 0n,
            gasUsed: 0n,
          };
        } else {
          console.log('Bundle not included or rejected');
        }
      } catch (error) {
        // If wait() doesn't exist or fails, try alternative status check
        console.log('Could not check bundle status, continuing...');
      }
    }

    return {
      success: false,
      error: 'Bundle not included within max blocks',
    };
  }

}
