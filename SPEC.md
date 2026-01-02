# Uniswap Firepit Arbitrage Contract

pub const FIREPIT: Address = address!("0x0D5Cd355e2aBEB8fb1552F56c965B867346d6721");
pub const UNI_TOKEN: Address = address!("0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984");
pub const TOKEN_JAR: Address = address!("0xf38521f130fcCF29dB1961597bc5d2B60F995f85");

pub const WETH: Address = address!("0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2");
pub const USDC: Address = address!("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48");

pub const UNISWAP_V3_FACTORY: Address = address!("0x1F98431c8aD98523631AE4a59f267346ea31F984");
pub const UNISWAP_V3_QUOTER: Address = address!("0x61fFE014bA17989E743c5F6cB21bF9697530B21e");
pub const UNISWAP_V3_FEE_ADAPTER: Address = address!("0x5E74C9f42EEd283bFf3744fBD1889d398d40867d");


TOKEN_JAR = Contract that holds the tokens collected as fees
FIREPIT = Contract that can release TOKEN_JAR funds to the caller in exchange for burning `threshold` amount of UNI tokens
`MAX_RELEASE_LENGTH` is the maximum number of tokens that can be released by the Firepit in a single transaction in exchange for burning `threshold` amount of UNI tokens
`threshold` = FIREPIT.threshold() (4000 UNI at the time of writing)

`./abis` contains ABIs for most relevant contracts here

## For Uniswap v2
Uniswap v2 Protocol Fees are automatically pushed to the AssetSink contract, but are represented as ERC-20 LP tokens. These ERC-20 LP tokens represent a combination of token0 and token1

To compute the underlying amount of token0 and token1 represented by the LP tokens, integrators can use the following formula:

```solidity
IUniswapV2Pair pair;

function getUnderlyingAmounts(uint256 lpTokens) external view returns (uint256 amount0, uint256 amount1) {
    uint256 totalSupply = pair.totalSupply();
    uint256 poolBalance0 = IERC20(pair.token0()).balanceOf(address(pair));
    uint256 poolBalance1 = IERC20(pair.token1()).balanceOf(address(pair));

    amount0 = (lpTokens * poolBalance0) / totalSupply;
    amount1 = (lpTokens * poolBalance1) / totalSupply;
}
```

## For Uniswap v3

In the Uniswap Protocol Fee system, Uniswap v3 fees must be collected to the AssetSink before they are eligible for release.

tip
We recommend that integrators check and collect Uniswap v3 fees before calling Firepit.release(), to ensure the maximum assets are released.

Collection is available via IV3FeeAdapter.collect()

```solidity
IV3FeeAdapter v3FeeController;

struct CollectParams {
  /// @param pool The pool to collect fees from.
  address pool;
  /// @param amount0Requested The amount of token0 to collect. If this is higher than the total
  /// collectable amount, it will collect all but 1 wei of the total token0 allotment.
  uint128 amount0Requested;
  /// @param amount1Requested The amount of token1 to collect. If this is higher than the total
  /// collectable amount, it will collect all but 1 wei of the total token1 allotment.
  uint128 amount1Requested;
}

function collectAndRelease(
    CollectParams memory collectParams,
    uint256 _nonce,
    Currency[] memory assets,
    address recipient
) external {
    v3FeeController.collect(collectParams);
    firepit.release(_nonce, assets, recipient);
}
```

----

## High Level Workflow

- Index ERC-20 `Transfer` events to/from the `TOKEN_JAR` contract
- Index all Uniswap v3 pools that exist and their accumulated protocol fees

At all times, we need to keep track of the total $UNI value of the top `MAX_RELEASE_LENGTH` tokens in the `TOKEN_JAR`.

But, importantly, not all those tokens are necessarily already in the `TOKEN_JAR` contract. 

- ERC-20 tokens that already exist in TOKEN_JAR
- Underlying ERC-20 balances of Uniswap v2 LP tokens that exist in TOKEN_JAR
- ERC-20 tokens that *will be* in the TOKEN_JAR if `collect` is called on the relevant Uniswap v3 pools

If at any point there is a situation where the top `MAX_RELEASE_LENGTH` tokens that *CAN BE* in the `TOKEN_JAR` and their total $UNI value is higher than `threshold` amount of UNI tokens, we need to:

1. Call our Arbitrage contract with the relevant input arguments
2. Arbitrage contract collects Uni v3 fees from relevant pools if necessary
3. Arbitrage contract flash loans `threshold` UNI from Aave
4. Arbitrage contract calls `FIREPIT.release()` to release the `MAX_RELEASE_LENGTH` top tokens to ourselves in exchange for the UNI
5. For any Uni v2 LP tokens we received, we remove the liquidity from Uni v2 and get back underlying ERC-20 tokens
6. For the final set of all ERC-20 tokens we have, we sell them all in exchange for $UNI token on Uni v2/v3
7. Arbitrage contract checks if we made back `threshold + minProfit` amount of UNI tokens from all the sales
8. If no, revert the transaction
9. If yes, we pay back the Aave flash loan and transfer leftover UNI tokens to an owner address

## Considerations

We have access to an unlimited rate limit Etherum mainnet RPC, so rate limit is not a concern.

Performance is critical, we need to be the first MEV searcher to identify an arbitrage opportunity if found and execute it before anyone else.

We should simulate the entire process to ensure that we can make a profit before executing it.
