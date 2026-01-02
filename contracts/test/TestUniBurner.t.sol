// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {UniBurner, IV3FeeAdapter} from "../src/UniBurner.sol";
import {Test} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";

contract DeployUniBurner is Test {
    // UniBurner uniBurner = UniBurner(payable(0x26D089A1535BaC9e9Cf5D7fEcCaB3C8Eb79b5B66));
    UniBurner uniBurner;

    function setUp() public {
        vm.createSelectFork("http://localhost:8545", 24148678);
        uniBurner = new UniBurner(0x2f39d218133AFaB8F2B819B1066c7E434Ad94E9e);
        // vm.startPrank(uniBurner.owner());
    }

    function test_a() public {
        address[] memory lpTokens = new address[](0);
        address[] memory assetsToRelease = new address[](20);
        assetsToRelease[0] = 0xdAC17F958D2ee523a2206206994597C13D831ec7;
        assetsToRelease[1] = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
        assetsToRelease[2] = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
        assetsToRelease[3] = 0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599;
        assetsToRelease[4] = 0x514910771AF9Ca656af840dff83E8264EcF986CA;
        assetsToRelease[5] = 0x77E06c9eCCf2E797fd462A92B6D7642EF85b0A44;
        assetsToRelease[6] = 0x0000000000c5dc95539589fbD24BE07c6C14eCa4;
        assetsToRelease[7] = 0x72e4f9F808C49A2a61dE9C5896298920Dc4EEEa9;
        assetsToRelease[8] = 0x5A98FcBEA516Cf06857215779Fd812CA3beF1B32;
        assetsToRelease[9] = 0x6De037ef9aD2725EB40118Bb1702EBb27e4Aeb24;
        assetsToRelease[10] = 0xCaB84bc21F9092167fCFe0ea60f5CE053ab39a1E;
        assetsToRelease[11] = 0xF3e4872e6a4cF365888D93b6146a2bAA7348F1A4;
        assetsToRelease[12] = 0x4a220E6096B25EADb88358cb44068A3248254675;
        assetsToRelease[13] = 0x8881562783028F5c1BCB985d2283D5E170D88888;
        assetsToRelease[14] = 0x467Bccd9d29f223BcE8043b84E8C8B282827790F;
        assetsToRelease[15] = 0x77777FeDdddFfC19Ff86DB637967013e6C6A116C;
        assetsToRelease[16] = 0x4c9EDD5852cd905f086C759E8383e09bff1E68B3;
        assetsToRelease[17] = 0x64aa3364F17a4D01c6f1751Fd97C2BD3D7e7f1D5;
        assetsToRelease[18] = 0xaA7a9CA87d3694B5755f213B5D04094b8d0F0A6F;
        assetsToRelease[19] = 0x94a8b4EE5CD64C79D0Ee816f467EA73009f51aA0;

        IV3FeeAdapter.CollectParams[]
            memory v3Collections = new IV3FeeAdapter.CollectParams[](19);
        v3Collections[0] = IV3FeeAdapter.CollectParams({
            pool: 0x4e68Ccd3E89f51C3074ca5072bbAC773960dFa36,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[1] = IV3FeeAdapter.CollectParams({
            pool: 0xa6Cc3C2531FdaA6Ae1A3CA84c2855806728693e8,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[2] = IV3FeeAdapter.CollectParams({
            pool: 0x8ad599c3A0ff1De082011EFDDc58f1908eb6e6D8,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[3] = IV3FeeAdapter.CollectParams({
            pool: 0xCBCdF9626bC03E24f779434178A73a0B4bad62eD,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[4] = IV3FeeAdapter.CollectParams({
            pool: 0x433a00819C771b33FA7223a5B3499b24FBCd1bBC,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[5] = IV3FeeAdapter.CollectParams({
            pool: 0xC4ce8E63921b8B6cBdB8fCB6Bd64cC701Fb926f2,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[6] = IV3FeeAdapter.CollectParams({
            pool: 0x25392D7129040710f152174Af5019004a6F9b18d,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[7] = IV3FeeAdapter.CollectParams({
            pool: 0xa3f558aebAecAf0e11cA4b2199cC5Ed341edfd74,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[8] = IV3FeeAdapter.CollectParams({
            pool: 0xE936f0073549AD8b1fA53583600d629Ba9375161,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[9] = IV3FeeAdapter.CollectParams({
            pool: 0xd19393e02c3cc60C21A89b5e85656fF1122eBd51,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[10] = IV3FeeAdapter.CollectParams({
            pool: 0xEeb8F880EAd7281A301ef2E6791A6bBe790603eD,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[11] = IV3FeeAdapter.CollectParams({
            pool: 0x24EE2c6B9597F035088CDa8575E9D5e15a84B9DF,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[12] = IV3FeeAdapter.CollectParams({
            pool: 0xD0A4c8A1a14530C7C9EfDaD0BA37E8cF4204d230,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[13] = IV3FeeAdapter.CollectParams({
            pool: 0xf359492d26764481002eD88BD2acae83cA50B5C9,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[14] = IV3FeeAdapter.CollectParams({
            pool: 0x97a5a0B2D7Ed3accb7FD6404A1f5CA29320905AF,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[15] = IV3FeeAdapter.CollectParams({
            pool: 0x9Aac67dEeF711D438AD711Ae495B8CB43a6eE1A8,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[16] = IV3FeeAdapter.CollectParams({
            pool: 0x88051B0eea095007D3bEf21aB287Be961f3d8598,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[17] = IV3FeeAdapter.CollectParams({
            pool: 0xb1914469141Ebb6e244e75cEe3f35d43BF6B85e5,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });
        v3Collections[18] = IV3FeeAdapter.CollectParams({
            pool: 0xbA2a013b29631d3277BBBCE80C970D06C1Bda0C3,
            amount0Requested: 340282366920938463463374607431768211455,
            amount1Requested: 340282366920938463463374607431768211455
        });

        UniBurner.SwapInstruction[]
            memory swaps = new UniBurner.SwapInstruction[](21);

        swaps[0] = UniBurner.SwapInstruction({
            pool: 0xD0A4c8A1a14530C7C9EfDaD0BA37E8cF4204d230,
            token: 0x8881562783028F5c1BCB985d2283D5E170D88888,
            isV3: true
        });
        swaps[1] = UniBurner.SwapInstruction({
            pool: 0xE6D7EbB9f1a9519dc06D557e03C522d53520e76A,
            token: 0x4c9EDD5852cd905f086C759E8383e09bff1E68B3,
            isV3: true
        });
        swaps[2] = UniBurner.SwapInstruction({
            pool: 0xEeb8F880EAd7281A301ef2E6791A6bBe790603eD,
            token: 0xF3e4872e6a4cF365888D93b6146a2bAA7348F1A4,
            isV3: true
        });
        swaps[3] = UniBurner.SwapInstruction({
            pool: 0xbA2a013b29631d3277BBBCE80C970D06C1Bda0C3,
            token: 0x94a8b4EE5CD64C79D0Ee816f467EA73009f51aA0,
            isV3: true
        });
        swaps[4] = UniBurner.SwapInstruction({
            pool: 0x88051B0eea095007D3bEf21aB287Be961f3d8598,
            token: 0x64aa3364F17a4D01c6f1751Fd97C2BD3D7e7f1D5,
            isV3: true
        });
        swaps[5] = UniBurner.SwapInstruction({
            pool: 0xb1914469141Ebb6e244e75cEe3f35d43BF6B85e5,
            token: 0xaA7a9CA87d3694B5755f213B5D04094b8d0F0A6F,
            isV3: true
        });
        swaps[6] = UniBurner.SwapInstruction({
            pool: 0xc7bBeC68d12a0d1830360F8Ec58fA599bA1b0e9b,
            token: 0xdAC17F958D2ee523a2206206994597C13D831ec7,
            isV3: true
        });
        swaps[7] = UniBurner.SwapInstruction({
            pool: 0xE0554a476A092703abdB3Ef35c80e0D76d32939F,
            token: 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48,
            isV3: true
        });
        swaps[8] = UniBurner.SwapInstruction({
            pool: 0x4585FE77225b41b697C938B018E2Ac67Ac5a20c0,
            token: 0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599,
            isV3: true
        });
        swaps[9] = UniBurner.SwapInstruction({
            pool: 0x5d4F3C6fA16908609BAC31Ff148Bd002AA6b8c83,
            token: 0x514910771AF9Ca656af840dff83E8264EcF986CA,
            isV3: true
        });
        swaps[10] = UniBurner.SwapInstruction({
            pool: 0x25392D7129040710f152174Af5019004a6F9b18d,
            token: 0x72e4f9F808C49A2a61dE9C5896298920Dc4EEEa9,
            isV3: true
        });
        swaps[11] = UniBurner.SwapInstruction({
            pool: 0xf359492d26764481002eD88BD2acae83cA50B5C9,
            token: 0x467Bccd9d29f223BcE8043b84E8C8B282827790F,
            isV3: true
        });
        swaps[12] = UniBurner.SwapInstruction({
            pool: 0x0C722a487876989Af8a05FFfB6e32e45cc23FB3A,
            token: 0x77777FeDdddFfC19Ff86DB637967013e6C6A116C,
            isV3: false
        });
        swaps[13] = UniBurner.SwapInstruction({
            pool: 0xd19393e02c3cc60C21A89b5e85656fF1122eBd51,
            token: 0xCaB84bc21F9092167fCFe0ea60f5CE053ab39a1E,
            isV3: true
        });
        swaps[14] = UniBurner.SwapInstruction({
            pool: 0x24EE2c6B9597F035088CDa8575E9D5e15a84B9DF,
            token: 0x4a220E6096B25EADb88358cb44068A3248254675,
            isV3: true
        });
        swaps[15] = UniBurner.SwapInstruction({
            pool: 0x4628a0A564DEBFc8798eb55DB5c91f2200486c24,
            token: 0x6De037ef9aD2725EB40118Bb1702EBb27e4Aeb24,
            isV3: true
        });
        swaps[16] = UniBurner.SwapInstruction({
            pool: 0xC4ce8E63921b8B6cBdB8fCB6Bd64cC701Fb926f2,
            token: 0x0000000000c5dc95539589fbD24BE07c6C14eCa4,
            isV3: true
        });
        swaps[17] = UniBurner.SwapInstruction({
            pool: 0xa3f558aebAecAf0e11cA4b2199cC5Ed341edfd74,
            token: 0x5A98FcBEA516Cf06857215779Fd812CA3beF1B32,
            isV3: true
        });
        swaps[18] = UniBurner.SwapInstruction({
            pool: 0x2982d3295A0E1a99e6E88Ece0E93FfDfc5c761ae,
            token: 0x77E06c9eCCf2E797fd462A92B6D7642EF85b0A44,
            isV3: true
        });
        swaps[19] = UniBurner.SwapInstruction({
            token: 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2,
            pool: 0x360b9726186C0F62cc719450685ce70280774Dc8,
            isV3: true
        });
        swaps[20] = UniBurner.SwapInstruction({
            token: 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48,
            pool: 0xD0fC8bA7E267f2bc56044A7715A489d851dC6D78,
            isV3: true
        });

        UniBurner.ExecuteParams memory params = UniBurner.ExecuteParams({
            lpTokens: lpTokens,
            assetsToRelease: assetsToRelease,
            v3Collections: v3Collections,
            swaps: swaps,
            minProfit: 10 ether
        });

        uniBurner.executeArbitrage(params);
    }
}
