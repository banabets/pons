// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {Bonded, IERC20Burnable} from "../src/Bonded.sol";

/// Deploys Bonded on Robinhood Chain. You sign it with your own wallet, see README.md.
///   BONDED_OWNER=0xYourWallet forge script script/Deploy.s.sol --rpc-url robinhood --broadcast --interactives 1
contract Deploy is Script {
    address constant PONSPAYS = 0x883c190EA6340e468CC3c38A92dFCb5BCbAf4297;

    function run() external returns (Bonded bonded) {
        address owner = vm.envAddress("BONDED_OWNER");

        Bonded.Tier[3] memory t;
        t[0] = Bonded.Tier({amount: 1_000_000e18, duration: 1 days, maxDropBps: 2000}); // bronze
        t[1] = Bonded.Tier({amount: 5_000_000e18, duration: 7 days, maxDropBps: 1000}); // silver
        t[2] = Bonded.Tier({amount: 20_000_000e18, duration: 30 days, maxDropBps: 500}); // gold

        address[] memory factories = new address[](2);
        factories[0] = 0x134216dE473810945cD63d6c874e7a5c42E64ced;
        factories[1] = 0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e;

        vm.startBroadcast();
        bonded = new Bonded(IERC20Burnable(PONSPAYS), t, factories, owner);
        vm.stopBroadcast();

        console.log("Bonded deployed at", address(bonded));
    }
}
