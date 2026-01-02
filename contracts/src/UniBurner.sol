// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IPoolAddressesProvider} from "aave-v3-core/contracts/interfaces/IPoolAddressesProvider.sol";
import {IPool} from "aave-v3-core/contracts/interfaces/IPool.sol";
import {IFlashLoanSimpleReceiver} from "aave-v3-core/contracts/flashloan/interfaces/IFlashLoanSimpleReceiver.sol";

interface IFirepit {
    function release(
        uint256 _nonce,
        address[] calldata assets,
        address recipient
    ) external;

    function nonce() external view returns (uint256);

    function threshold() external view returns (uint256);

    function MAX_RELEASE_LENGTH() external view returns (uint256);
}

interface IV3FeeAdapter {
    struct CollectParams {
        address pool;
        uint128 amount0Requested;
        uint128 amount1Requested;
    }

    struct Collected {
        uint128 amount0Collected;
        uint128 amount1Collected;
    }

    function collect(
        CollectParams[] calldata collectParams
    ) external returns (Collected[] memory amountsCollected);
}

interface IUniswapV2Pair {
    function token0() external view returns (address);

    function token1() external view returns (address);

    function burn(
        address to
    ) external returns (uint256 amount0, uint256 amount1);

    function transfer(address to, uint256 value) external returns (bool);
}

interface IUniswapV2Router {
    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts);
}

interface IUniswapV3Pool {
    function swap(
        address recipient,
        bool zeroForOne,
        int256 amountSpecified,
        uint160 sqrtPriceLimitX96,
        bytes calldata data
    ) external returns (int256 amount0, int256 amount1);

    function token0() external view returns (address);

    function token1() external view returns (address);
}

contract UniBurner is IFlashLoanSimpleReceiver, Ownable {
    using SafeERC20 for IERC20;

    IPoolAddressesProvider public immutable ADDRESSES_PROVIDER;
    IPool public immutable POOL;

    IUniswapV2Router public constant UNISWAP_V2_ROUTER =
        IUniswapV2Router(0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D);
    address public constant FIREPIT =
        0x0D5Cd355e2aBEB8fb1552F56c965B867346d6721;
    address public constant UNI_TOKEN =
        0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984;
    address public constant V3_FEE_ADAPTER =
        0x5E74C9f42EEd283bFf3744fBD1889d398d40867d;

    bytes32 private constant ACTIVE_SWAP_POOL_SLOT =
        keccak256("active.swap.pool");

    struct SwapInstruction {
        bool isV3;
        address pool;
        address token;
    }

    struct ExecuteParams {
        address[] lpTokens;
        address[] assetsToRelease;
        IV3FeeAdapter.CollectParams[] v3Collections;
        SwapInstruction[] swaps;
        uint256 minProfit;
    }

    error Unauthorized();

    constructor(address _addressesProvider) Ownable(msg.sender) {
        ADDRESSES_PROVIDER = IPoolAddressesProvider(_addressesProvider);
        POOL = IPool(IPoolAddressesProvider(_addressesProvider).getPool());
    }

    /**
     * @dev Entry point for executing the arbitrage
     * @param params Execution parameters including tokens, swaps, etc.
     */
    function executeArbitrage(
        ExecuteParams calldata params
    ) external onlyOwner {
        // Get current threshold and nonce from Firepit
        uint256 threshold = IFirepit(FIREPIT).threshold();

        // Initiate flash loan for threshold amount of UNI
        POOL.flashLoanSimple(
            address(this),
            UNI_TOKEN,
            threshold,
            abi.encode(params),
            0 // referral code
        );
    }

    /**
     * @dev Aave flash loan callback
     */
    function executeOperation(
        address asset,
        uint256 amount,
        uint256 premium,
        address initiator,
        bytes calldata params
    ) external override returns (bool) {
        if (msg.sender != address(POOL)) revert Unauthorized();
        if (initiator != address(this)) revert Unauthorized();
        if (asset != UNI_TOKEN) revert Unauthorized();

        ExecuteParams memory executeParams = abi.decode(
            params,
            (ExecuteParams)
        );

        // Step 1: Collect V3 fees if needed
        if (executeParams.v3Collections.length > 0) {
            for (uint256 i = 0; i < executeParams.v3Collections.length; i++) {
                IV3FeeAdapter.CollectParams[]
                    memory collectParams = new IV3FeeAdapter.CollectParams[](1);
                collectParams[0] = executeParams.v3Collections[i];
                try IV3FeeAdapter(V3_FEE_ADAPTER).collect(collectParams) {
                    // Handle success
                } catch {}
            }
        }

        // Step 2: Approve UNI for Firepit and call release
        IERC20(UNI_TOKEN).approve(FIREPIT, amount);
        uint256 nonce = IFirepit(FIREPIT).nonce();
        IFirepit(FIREPIT).release(
            nonce,
            executeParams.assetsToRelease,
            address(this)
        );

        // Step 3: Remove liquidity from V2 LP tokens
        for (uint256 i = 0; i < executeParams.lpTokens.length; i++) {
            address lpToken = executeParams.lpTokens[i];
            uint256 lpBalance = IERC20(lpToken).balanceOf(address(this));

            if (lpBalance > 0) {
                IUniswapV2Pair pair = IUniswapV2Pair(lpToken);
                require(pair.transfer(lpToken, lpBalance), "PTF"); // Send LP tokens to pair
                pair.burn(address(this)); // Burn and receive underlying tokens
            }
        }

        // Step 4: Execute all swaps to convert everything to UNI
        for (uint256 i = 0; i < executeParams.swaps.length; i++) {
            SwapInstruction memory swap = executeParams.swaps[i];
            if (swap.isV3) {
                _swapV3(swap);
            } else {
                _swapV2(swap);
            }
        }

        // Step 5: Check profit
        uint256 totalRepayment = amount + premium;
        uint256 uniBalance = IERC20(UNI_TOKEN).balanceOf(address(this));
        require(uniBalance > totalRepayment + executeParams.minProfit, "NEP");

        // Step 6: Approve repayment
        IERC20(UNI_TOKEN).approve(address(POOL), totalRepayment);

        // Step 7. Transfer Profit
        require(
            IERC20(UNI_TOKEN).transfer(owner(), uniBalance - totalRepayment),
            "PTF"
        );

        return true;
    }

    function _swapV3(SwapInstruction memory swap) internal {
        IUniswapV3Pool pool = IUniswapV3Pool(swap.pool);
        address token0 = pool.token0();
        address tokenIn = swap.token;

        bool zeroForOne = tokenIn == token0;
        uint256 amountIn = IERC20(tokenIn).balanceOf(address(this));

        _tstore(ACTIVE_SWAP_POOL_SLOT, swap.pool);
        pool.swap(
            address(this),
            zeroForOne,
            // forge-lint: disable-next-line(unsafe-typecast)
            int256(amountIn),
            zeroForOne
                ? 4295128740
                : 1461446703485210103287273052203988822378723970341,
            ""
        );
    }

    function _swapV2(SwapInstruction memory swap) internal {
        IUniswapV2Pair pair = IUniswapV2Pair(swap.pool);
        address token0 = pair.token0();
        address token1 = pair.token1();

        uint256 amountIn = IERC20(swap.token).balanceOf(address(this));
        IERC20(swap.token).approve(address(UNISWAP_V2_ROUTER), amountIn);

        address[] memory path = new address[](2);
        path[0] = swap.token;
        path[1] = token0 == swap.token ? token1 : token0;

        UNISWAP_V2_ROUTER.swapExactTokensForTokens(
            amountIn,
            0,
            path,
            address(this),
            block.timestamp
        );
    }

    /**
     * @dev Uniswap V3 callback for swaps
     */
    function uniswapV3SwapCallback(
        int256 amount0Delta,
        int256 amount1Delta,
        bytes calldata /*data*/
    ) external {
        require(msg.sender == _tload(ACTIVE_SWAP_POOL_SLOT), "NAP");
        // Pay the pool
        IUniswapV3Pool pool = IUniswapV3Pool(msg.sender);
        if (amount0Delta > 0) {
            IERC20 token0 = IERC20(pool.token0());
            require(token0.balanceOf(address(this)) >= uint256(amount0Delta), "INSF0");

            // forge-lint: disable-next-line(unsafe-typecast)
            token0.safeTransfer(msg.sender, uint256(amount0Delta));
        } else if (amount1Delta > 0) {
            IERC20 token1 = IERC20(pool.token1());
            require(token1.balanceOf(address(this)) >= uint256(amount1Delta), "INSF1");
            // forge-lint: disable-next-line(unsafe-typecast)
            token1.safeTransfer(msg.sender, uint256(amount1Delta));
        }
    }

    /**
     * @dev Emergency function to withdraw any ERC20 tokens
     */
    function withdrawToken(address token) external onlyOwner {
        uint256 amount = IERC20(token).balanceOf(address(this));
        require(IERC20(token).transfer(owner(), amount), "WTF");
    }

    /**
     * @dev Emergency function to withdraw ETH
     */
    function withdrawEth() external onlyOwner {
        (bool success, ) = payable(owner()).call{value: address(this).balance}(
            ""
        );
        require(success, "Transfer failed");
    }

    function _tstore(bytes32 slot, address value) private {
        assembly {
            tstore(slot, value)
        }
    }

    function _tload(bytes32 slot) private view returns (address value) {
        assembly {
            value := tload(slot)
        }
    }

    receive() external payable {}
}
