// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {UniBurner} from "../src/UniBurner.sol";
import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

contract DeployUniBurner is Script {
    address AAVE_ADDRESSES_PROVIDER =
        0x2f39d218133AFaB8F2B819B1066c7E434Ad94E9e;

    function run() public {
        vm.startBroadcast();
        UniBurner uniBurner = new UniBurner(AAVE_ADDRESSES_PROVIDER);
        console2.log("UniBurner deployed at", address(uniBurner));
        vm.stopBroadcast();
    }
}
