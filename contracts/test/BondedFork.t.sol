// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Bonded, IERC20Burnable} from "../src/Bonded.sol";

interface IERC20View {
    function balanceOf(address) external view returns (uint256);
    function totalSupply() external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function approve(address, uint256) external returns (bool);
}

/// Runs against a local fork of Robinhood Chain mainnet with the real $PONSPAYS and real Pons
/// factories. Nothing is sent to the network. Run with:
///   ROBINHOOD_RPC_URL=https://rpc.mainnet.chain.robinhood.com forge test --match-contract Fork
contract BondedForkTest is Test {
    address constant PONSPAYS = 0x883c190EA6340e468CC3c38A92dFCb5BCbAf4297;
    address constant FACTORY_A = 0x134216dE473810945cD63d6c874e7a5c42E64ced; // launched $PONSPAYS
    address constant FACTORY_B = 0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e; // launched $VAULT
    address constant VAULT = 0xCC79700806af486A19dEf6bda0Bf5700E67D1062;
    address constant VAULT_CREATOR = 0x9B237131572f8da2E89980199A22203eC7A4B119;

    Bonded bonded;
    bool forked;

    function setUp() public {
        string memory rpc = vm.envOr("ROBINHOOD_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        forked = true;

        Bonded.Tier[3] memory t;
        t[0] = Bonded.Tier({amount: 1_000_000e18, duration: 1 days, maxDropBps: 2000});
        t[1] = Bonded.Tier({amount: 5_000_000e18, duration: 7 days, maxDropBps: 1000});
        t[2] = Bonded.Tier({amount: 20_000_000e18, duration: 30 days, maxDropBps: 500});
        address[] memory fs = new address[](2);
        fs[0] = FACTORY_A;
        fs[1] = FACTORY_B;
        bonded = new Bonded(IERC20Burnable(PONSPAYS), t, fs, address(this));
    }

    function test_fork_realLaunchBondAndSlash() public {
        if (!forked) return;
        uint256 bag = IERC20View(VAULT).balanceOf(VAULT_CREATOR);
        if (bag == 0) {
            // creator sold everything already; give them a bag on the fork to exercise the flow
            deal(VAULT, VAULT_CREATOR, 41_200_000e18);
            bag = 41_200_000e18;
        }
        deal(PONSPAYS, VAULT_CREATOR, 5_000_000e18);

        vm.startPrank(VAULT_CREATOR);
        IERC20View(PONSPAYS).approve(address(bonded), type(uint256).max);
        uint256 id = bonded.bond(VAULT, 1);
        vm.stopPrank();

        // real $PONSPAYS takes no fee on plain transfers
        assertEq(bonded.getBond(id).amount, 5_000_000e18);
        assertEq(bonded.getBond(id).snapshot, bag);

        vm.prank(VAULT_CREATOR);
        IERC20View(VAULT).transfer(address(0xdead), bag / 2);

        uint256 supply = IERC20View(PONSPAYS).totalSupply();
        address reporter = makeAddr("reporter");
        vm.prank(reporter);
        bonded.slash(id);
        assertEq(IERC20View(PONSPAYS).balanceOf(reporter), 500_000e18);
        assertEq(IERC20View(PONSPAYS).totalSupply(), supply - 4_500_000e18); // real burn
    }

    function test_fork_realLaunchUnlock() public {
        if (!forked) return;
        if (IERC20View(VAULT).balanceOf(VAULT_CREATOR) == 0) deal(VAULT, VAULT_CREATOR, 1e24);
        deal(PONSPAYS, VAULT_CREATOR, 1_000_000e18);
        vm.startPrank(VAULT_CREATOR);
        IERC20View(PONSPAYS).approve(address(bonded), type(uint256).max);
        uint256 id = bonded.bond(VAULT, 0);
        vm.stopPrank();
        vm.warp(block.timestamp + 1 days);
        bonded.unlock(id);
        assertEq(IERC20View(PONSPAYS).balanceOf(VAULT_CREATOR), 1_000_000e18);
    }

    function test_fork_otherFactoryVersionWorks() public {
        if (!forked) return;
        // $PONSPAYS itself was launched by the older factory. Its creator can bond it.
        address c = 0xBA18C9Ae33693D2E9F0e361984C550163F29FE02;
        if (IERC20View(PONSPAYS).balanceOf(c) == 0) deal(PONSPAYS, c, 10_000_000e18);
        uint256 have = IERC20View(PONSPAYS).balanceOf(c);
        deal(PONSPAYS, c, have + 1_000_000e18);
        vm.startPrank(c);
        IERC20View(PONSPAYS).approve(address(bonded), type(uint256).max);
        bonded.bond(PONSPAYS, 0);
        vm.stopPrank();
    }

    function test_fork_nonCreatorRejected() public {
        if (!forked) return;
        address rando = makeAddr("rando");
        deal(VAULT, rando, 1e24);
        deal(PONSPAYS, rando, 5_000_000e18);
        vm.startPrank(rando);
        IERC20View(PONSPAYS).approve(address(bonded), type(uint256).max);
        vm.expectRevert(Bonded.NotCreator.selector);
        bonded.bond(VAULT, 1);
        vm.stopPrank();
    }

    function test_fork_tokenFromWrongFactoryRejected() public {
        if (!forked) return;
        // Ask factory A about a token factory B launched: must not pass as a Pons launch.
        (bool ok, bytes memory ret) = FACTORY_A.staticcall(abi.encodeWithSignature("getLaunchedToken(address)", VAULT));
        assertTrue(ok);
        address first;
        assembly {
            first := mload(add(ret, 32))
        }
        assertEq(first, address(0));
    }
}
