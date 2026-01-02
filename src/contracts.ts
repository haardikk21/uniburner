import { createPublicClient, http, type Address, type PublicClient, getContract } from 'viem';
import { mainnet } from 'viem/chains';
import { firepitAbi } from './abis/firepit';
import { erc20Abi } from './abis/erc20';
import { uniswapV3FactoryAbi } from './abis/uniswapV3Factory';
import { uniswapV3PoolAbi } from './abis/uniswapV3Pool';
import { uniswapV3QuoterAbi } from './abis/uniswapV3Quoter';
import { uniswapV3FeeAdapterAbi } from './abis/uniswapV3FeeAdapter';
import {
  FIREPIT,
  TOKEN_JAR,
  UNI_TOKEN,
  UNISWAP_V3_FACTORY,
  UNISWAP_V3_QUOTER,
  UNISWAP_V3_FEE_ADAPTER,
  UNISWAP_V2_FACTORY,
  UNISWAP_V2_ROUTER,
} from './constants';
import { uniburnerAbi } from './abis/uniburner';
import { uniswapV2Pair } from './abis/uniswapV2Pair';
import { uniswapV2FactoryAbi } from './abis/uniswapV2Factory';
import { uniswapV2RouterAbi } from './abis/uniswapV2Router';

export function createClient(rpcUrl: string): PublicClient {
  return createPublicClient({
    chain: mainnet,
    transport: http(rpcUrl),
    batch: {
      multicall: true
    }
  });
}

export function getFirepitContract(client: PublicClient) {
  return getContract({
    address: FIREPIT as Address,
    abi: firepitAbi,
    client,
  });
}

export function getTokenJarContract(client: PublicClient) {
  return getContract({
    address: TOKEN_JAR as Address,
    abi: erc20Abi, // TokenJar is an ERC20 contract
    client,
  });
}

export function getERC20Contract(address: Address, client: PublicClient) {
  return getContract({
    address,
    abi: erc20Abi,
    client,
  });
}

export function getUniV3FactoryContract(client: PublicClient) {
  return getContract({
    address: UNISWAP_V3_FACTORY as Address,
    abi: uniswapV3FactoryAbi,
    client,
  });
}

export function getUniV3PoolContract(address: Address, client: PublicClient) {
  return getContract({
    address,
    abi: uniswapV3PoolAbi,
    client,
  });
}

export function getUniV3QuoterContract(client: PublicClient) {
  return getContract({
    address: UNISWAP_V3_QUOTER as Address,
    abi: uniswapV3QuoterAbi,
    client,
  });
}

export function getUniV3FeeAdapterContract(client: PublicClient) {
  return getContract({
    address: UNISWAP_V3_FEE_ADAPTER as Address,
    abi: uniswapV3FeeAdapterAbi,
    client,
  });
}

export function getUniV2PairContract(address: Address, client: PublicClient) {
  return getContract({
    address,
    abi: uniswapV2Pair,
    client
  })
}

export function getUniV2FactoryContract(client: PublicClient) {
  return getContract({
    address: UNISWAP_V2_FACTORY as Address,
    abi: uniswapV2FactoryAbi,
    client,
  });
}

export function getUniV2RouterContract(client: PublicClient) {
  return getContract({
    address: UNISWAP_V2_ROUTER as Address,
    abi: uniswapV2RouterAbi,
    client,
  })
}
