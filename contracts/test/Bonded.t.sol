// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Bonded, IERC20Burnable} from "../src/Bonded.sol";
import {MockERC20, MockPonsToken, MockPonsFactory, FeeOnTransferERC20, ReentrantStake} from "./mocks/Mocks.sol";

contract BondedTest is Test {
    Bonded bonded;
    MockERC20 stake;
    MockPonsFactory factory;
    MockPonsToken token;

    address owner = makeAddr("owner");
    address creator = makeAddr("creator");
    address buyer = makeAddr("buyer");
    address reporter = makeAddr("reporter");

    uint256 constant BAG = 41_200_000e18;
    uint256 constant BRONZE = 1_000_000e18;
    uint256 constant SILVER = 5_000_000e18;
    uint256 constant GOLD = 20_000_000e18;

    function _tiers() internal pure returns (Bonded.Tier[3] memory t) {
        t[0] = Bonded.Tier({amount: BRONZE, duration: 1 days, maxDropBps: 2000});
        t[1] = Bonded.Tier({amount: SILVER, duration: 7 days, maxDropBps: 1000});
        t[2] = Bonded.Tier({amount: GOLD, duration: 30 days, maxDropBps: 500});
    }

    function setUp() public {
        stake = new MockERC20("PonsPay", "PONSPAYS");
        factory = new MockPonsFactory();
        token = new MockPonsToken(creator, address(factory));
        factory.register(address(token), creator);

        address[] memory fs = new address[](1);
        fs[0] = address(factory);
        bonded = new Bonded(IERC20Burnable(address(stake)), _tiers(), fs, owner);

        stake.mint(creator, 100_000_000e18);
        token.mint(creator, BAG);
        vm.prank(creator);
        stake.approve(address(bonded), type(uint256).max);
    }

    function _bond(uint8 tier) internal returns (uint256) {
        vm.prank(creator);
        return bonded.bond(address(token), tier);
    }

    // ------------------------------------------------------------ bonding

    function test_bond_locksStakeAndSnapshotsBag() public {
        uint256 id = _bond(1);
        Bonded.Bond memory b = bonded.getBond(id);
        assertEq(b.creator, creator);
        assertEq(b.token, address(token));
        assertEq(b.amount, SILVER);
        assertEq(b.snapshot, BAG);
        assertEq(b.end, block.timestamp + 7 days);
        assertEq(b.maxDropBps, 1000);
        assertEq(uint8(b.status), uint8(Bonded.Status.Active));
        assertEq(stake.balanceOf(address(bonded)), SILVER);
        assertEq(bonded.activeBondOf(address(token)), id + 1);
        assertEq(bonded.limitOf(id), (BAG * 9000) / 10000);
    }

    function test_bond_emitsEvent() public {
        vm.expectEmit(true, true, true, true);
        emit Bonded.BondCreated(0, creator, address(token), 2, GOLD, BAG, uint64(block.timestamp + 30 days));
        _bond(2);
    }

    function test_bond_revertsForNonCreator() public {
        stake.mint(buyer, SILVER);
        token.mint(buyer, 1e18);
        vm.startPrank(buyer);
        stake.approve(address(bonded), SILVER);
        vm.expectRevert(Bonded.NotCreator.selector);
        bonded.bond(address(token), 1);
        vm.stopPrank();
    }

    function test_bond_revertsForFakeTokenClaimingRealFactory() public {
        // Claims the real factory and the caller as deployer, but the factory never launched it.
        MockPonsToken fake = new MockPonsToken(creator, address(factory));
        fake.mint(creator, BAG);
        vm.prank(creator);
        vm.expectRevert(Bonded.NotAPonsLaunch.selector);
        bonded.bond(address(fake), 1);
    }

    function test_bond_revertsForUnknownFactory() public {
        MockPonsFactory other = new MockPonsFactory();
        MockPonsToken t = new MockPonsToken(creator, address(other));
        other.register(address(t), creator);
        t.mint(creator, BAG);
        vm.prank(creator);
        vm.expectRevert(Bonded.UnknownFactory.selector);
        bonded.bond(address(t), 1);
    }

    function test_bond_revertsForPlainErc20() public {
        MockERC20 plain = new MockERC20("x", "x");
        vm.prank(creator);
        vm.expectRevert(Bonded.NotAPonsLaunch.selector);
        bonded.bond(address(plain), 1);
    }

    function test_bond_revertsForEOA() public {
        vm.prank(creator);
        vm.expectRevert(Bonded.NotAPonsLaunch.selector);
        bonded.bond(makeAddr("eoa"), 1);
    }

    function test_bond_revertsWithEmptyBag() public {
        vm.prank(creator);
        token.transfer(buyer, BAG);
        vm.prank(creator);
        vm.expectRevert(Bonded.EmptyBag.selector);
        bonded.bond(address(token), 0);
    }

    function test_bond_revertsTwiceOnSameToken() public {
        _bond(0);
        vm.prank(creator);
        vm.expectRevert(Bonded.AlreadyBonded.selector);
        bonded.bond(address(token), 2);
    }

    function test_bond_revertsBadTier() public {
        vm.prank(creator);
        vm.expectRevert(Bonded.BadTier.selector);
        bonded.bond(address(token), 3);
    }

    function test_bond_revertsWithoutEnoughStake() public {
        address poor = makeAddr("poor");
        MockPonsToken t = new MockPonsToken(poor, address(factory));
        factory.register(address(t), poor);
        t.mint(poor, 1e18);
        stake.mint(poor, BRONZE - 1);
        vm.startPrank(poor);
        stake.approve(address(bonded), type(uint256).max);
        vm.expectRevert(Bonded.TransferFailed.selector);
        bonded.bond(address(t), 0);
        vm.stopPrank();
    }

    function test_bond_revertsWhenPaused_butExistingBondsStillWork() public {
        uint256 id = _bond(0);
        vm.prank(owner);
        bonded.setPaused(true);

        address c2 = makeAddr("c2");
        MockPonsToken t2 = new MockPonsToken(c2, address(factory));
        factory.register(address(t2), c2);
        t2.mint(c2, 1e18);
        vm.prank(c2);
        vm.expectRevert(Bonded.Paused.selector);
        bonded.bond(address(t2), 0);

        // pause never blocks unlock
        vm.warp(block.timestamp + 1 days);
        bonded.unlock(id);
        assertEq(stake.balanceOf(creator), 100_000_000e18);
    }

    function test_bond_rejectsShortDepositFromFeeToken() public {
        FeeOnTransferERC20 fee = new FeeOnTransferERC20();
        address[] memory fs = new address[](1);
        fs[0] = address(factory);
        Bonded b2 = new Bonded(IERC20Burnable(address(fee)), _tiers(), fs, owner);
        fee.mint(creator, 100_000_000e18);
        vm.startPrank(creator);
        fee.approve(address(b2), type(uint256).max);
        vm.expectRevert(Bonded.ShortDeposit.selector);
        b2.bond(address(token), 0);
        vm.stopPrank();
    }

    function test_bond_onTheStakeTokenItself_snapshotExcludesTheBond() public {
        // A launch that is also the stake token (the $PONSPAYS creator bonding $PONSPAYS).
        address c = makeAddr("ponsCreator");
        MockPonsToken ps = new MockPonsToken(c, address(factory));
        factory.register(address(ps), c);
        address[] memory fs = new address[](1);
        fs[0] = address(factory);
        Bonded b2 = new Bonded(IERC20Burnable(address(ps)), _tiers(), fs, owner);
        ps.mint(c, SILVER + 2_000_000e18);
        vm.startPrank(c);
        ps.approve(address(b2), type(uint256).max);
        uint256 id = b2.bond(address(ps), 1);
        vm.stopPrank();
        assertEq(b2.getBond(id).snapshot, 2_000_000e18);
        assertFalse(b2.canSlash(id));
        vm.warp(block.timestamp + 7 days);
        b2.unlock(id);
        assertEq(ps.balanceOf(c), SILVER + 2_000_000e18);
    }

    function test_bond_onTheStakeTokenItself_withNothingLeftIsEmptyBag() public {
        address c = makeAddr("ponsCreator2");
        MockPonsToken ps = new MockPonsToken(c, address(factory));
        factory.register(address(ps), c);
        address[] memory fs = new address[](1);
        fs[0] = address(factory);
        Bonded b2 = new Bonded(IERC20Burnable(address(ps)), _tiers(), fs, owner);
        ps.mint(c, BRONZE);
        vm.startPrank(c);
        ps.approve(address(b2), type(uint256).max);
        vm.expectRevert(Bonded.EmptyBag.selector);
        b2.bond(address(ps), 0);
        vm.stopPrank();
    }

    // ------------------------------------------------------------ unlock

    function test_unlock_returnsFullBondAfterLock() public {
        uint256 id = _bond(1);
        vm.warp(block.timestamp + 7 days);
        assertTrue(bonded.canUnlock(id));
        vm.prank(buyer); // anyone can call, bond goes to the creator
        bonded.unlock(id);
        assertEq(stake.balanceOf(creator), 100_000_000e18);
        assertEq(stake.balanceOf(address(bonded)), 0);
        assertEq(uint8(bonded.getBond(id).status), uint8(Bonded.Status.Unlocked));
        assertEq(bonded.activeBondOf(address(token)), 0);
    }

    function test_unlock_revertsBeforeEnd() public {
        uint256 id = _bond(1);
        vm.warp(block.timestamp + 7 days - 1);
        vm.expectRevert(Bonded.StillLocked.selector);
        bonded.unlock(id);
    }

    function test_unlock_revertsIfBagDropped_thenSlashable() public {
        uint256 id = _bond(1);
        vm.warp(block.timestamp + 7 days);
        vm.prank(creator);
        token.transfer(buyer, BAG / 2); // sold before unlocking
        vm.expectRevert(Bonded.BagBelowLimit.selector);
        bonded.unlock(id);
        vm.prank(reporter);
        bonded.slash(id);
        assertEq(uint8(bonded.getBond(id).status), uint8(Bonded.Status.Slashed));
    }

    function test_unlock_twiceReverts() public {
        uint256 id = _bond(0);
        vm.warp(block.timestamp + 1 days);
        bonded.unlock(id);
        vm.expectRevert(Bonded.NotActive.selector);
        bonded.unlock(id);
    }

    function test_canRebondAfterUnlock() public {
        uint256 id = _bond(0);
        vm.warp(block.timestamp + 1 days);
        bonded.unlock(id);
        uint256 id2 = _bond(1);
        assertEq(id2, 1);
        assertEq(bonded.activeBondOf(address(token)), 2);
    }

    // ------------------------------------------------------------ slash

    function test_slash_burns90AndPays10() public {
        uint256 id = _bond(1);
        vm.prank(creator);
        token.transfer(buyer, (BAG * 64) / 100); // dumps 64%
        uint256 supplyBefore = stake.totalSupply();

        assertTrue(bonded.canSlash(id));
        vm.prank(reporter);
        bonded.slash(id);

        assertEq(stake.balanceOf(reporter), SILVER / 10);
        assertEq(stake.totalSupply(), supplyBefore - (SILVER * 9) / 10);
        assertEq(stake.balanceOf(address(bonded)), 0);
        assertEq(uint8(bonded.getBond(id).status), uint8(Bonded.Status.Slashed));
        assertEq(bonded.activeBondOf(address(token)), 0);
    }

    function test_slash_revertsWhileBagIntact() public {
        uint256 id = _bond(1);
        vm.expectRevert(Bonded.BagIntact.selector);
        bonded.slash(id);
    }

    function test_slash_exactlyAtLimitIsSafe_oneWeiUnderIsNot() public {
        uint256 id = _bond(1);
        uint256 limit = bonded.limitOf(id);
        vm.prank(creator);
        token.transfer(buyer, BAG - limit);
        assertFalse(bonded.canSlash(id));
        vm.expectRevert(Bonded.BagIntact.selector);
        bonded.slash(id);

        vm.prank(creator);
        token.transfer(buyer, 1);
        assertTrue(bonded.canSlash(id));
        bonded.slash(id);
    }

    function test_slash_movingToAnotherWalletCounts() public {
        uint256 id = _bond(2);
        vm.prank(creator);
        token.transfer(makeAddr("creatorAlt"), (BAG * 6) / 100); // gold allows 5%
        vm.prank(reporter);
        bonded.slash(id);
    }

    function test_buyingMoreNeverHurts() public {
        uint256 id = _bond(1);
        token.mint(creator, 10_000_000e18);
        assertFalse(bonded.canSlash(id));
        vm.warp(block.timestamp + 7 days);
        bonded.unlock(id);
    }

    function test_sellAndBuyBackBeforeAnyoneSlashes_isNotSlashable() public {
        uint256 id = _bond(1);
        vm.prank(creator);
        token.transfer(buyer, BAG / 2);
        vm.prank(buyer);
        token.transfer(creator, BAG / 2);
        vm.expectRevert(Bonded.BagIntact.selector);
        bonded.slash(id);
    }

    function test_slash_twiceReverts() public {
        uint256 id = _bond(1);
        vm.prank(creator);
        token.transfer(buyer, BAG);
        bonded.slash(id);
        vm.expectRevert(Bonded.NotActive.selector);
        bonded.slash(id);
    }

    function test_slash_afterUnlockReverts() public {
        uint256 id = _bond(0);
        vm.warp(block.timestamp + 1 days);
        bonded.unlock(id);
        vm.prank(creator);
        token.transfer(buyer, BAG); // free to sell once unlocked
        vm.expectRevert(Bonded.NotActive.selector);
        bonded.slash(id);
    }

    function test_slash_unknownIdReverts() public {
        vm.expectRevert(Bonded.NotActive.selector);
        bonded.slash(99);
    }

    // ------------------------------------------------------------ owner powers are limited

    function test_ownerOnly() public {
        vm.startPrank(buyer);
        vm.expectRevert(Bonded.NotOwner.selector);
        bonded.setFactory(address(1), true);
        vm.expectRevert(Bonded.NotOwner.selector);
        bonded.setPaused(true);
        vm.expectRevert(Bonded.NotOwner.selector);
        bonded.transferOwnership(buyer);
        vm.stopPrank();
    }

    function test_removingFactoryDoesNotTrapExistingBonds() public {
        uint256 id = _bond(0);
        vm.prank(owner);
        bonded.setFactory(address(factory), false);
        vm.warp(block.timestamp + 1 days);
        bonded.unlock(id);
        assertEq(stake.balanceOf(creator), 100_000_000e18);
    }

    function test_twoStepOwnership() public {
        vm.prank(owner);
        bonded.transferOwnership(buyer);
        assertEq(bonded.owner(), owner);
        vm.prank(reporter);
        vm.expectRevert(Bonded.NotOwner.selector);
        bonded.acceptOwnership();
        vm.prank(buyer);
        bonded.acceptOwnership();
        assertEq(bonded.owner(), buyer);
    }

    function test_constructorRejectsBadTiers() public {
        Bonded.Tier[3] memory t = _tiers();
        t[1].maxDropBps = 10_000;
        address[] memory fs = new address[](0);
        vm.expectRevert(Bonded.BadTier.selector);
        new Bonded(IERC20Burnable(address(stake)), t, fs, owner);
    }

    // ------------------------------------------------------------ reentrancy

    function test_reentrancyBlocked() public {
        ReentrantStake re = new ReentrantStake();
        address[] memory fs = new address[](1);
        fs[0] = address(factory);
        Bonded b2 = new Bonded(IERC20Burnable(address(re)), _tiers(), fs, owner);
        re.mint(creator, 100_000_000e18);
        vm.prank(creator);
        re.approve(address(b2), type(uint256).max);
        vm.prank(creator);
        uint256 id = b2.bond(address(token), 0);

        vm.warp(block.timestamp + 1 days);
        // The stake token tries to call unlock again while the first unlock is paying out.
        // The guard reverts the inner call, which makes the payout (and the whole unlock) fail.
        re.arm(address(b2), abi.encodeCall(Bonded.unlock, (id)));
        vm.expectRevert(Bonded.TransferFailed.selector);
        b2.unlock(id);
        assertEq(uint8(b2.getBond(id).status), uint8(Bonded.Status.Active));
        assertEq(re.balanceOf(address(b2)), BRONZE);

        // Same for slash re-entering slash.
        vm.prank(creator);
        token.transfer(buyer, BAG);
        re.arm(address(b2), abi.encodeCall(Bonded.slash, (id)));
        vm.expectRevert(Bonded.TransferFailed.selector);
        b2.slash(id);
        assertEq(re.balanceOf(address(b2)), BRONZE);
    }

    // ------------------------------------------------------------ views

    function test_getBondsPaging() public {
        _bond(0);
        assertEq(bonded.getBonds(0, 10).length, 1);
        assertEq(bonded.getBonds(1, 10).length, 0);
        assertEq(bonded.bondCount(), 1);
    }

    // ------------------------------------------------------------ fuzz

    /// The bond can never both be slashable and unlockable, and a slash never pays out more than
    /// was locked.
    function testFuzz_slashOrUnlock(uint8 tier, uint256 sold, uint32 elapsed) public {
        tier = uint8(bound(tier, 0, 2));
        sold = bound(sold, 0, BAG);
        uint256 id = _bond(tier);
        if (sold > 0) {
            vm.prank(creator);
            token.transfer(buyer, sold);
        }
        vm.warp(block.timestamp + elapsed);

        Bonded.Bond memory b = bonded.getBond(id);
        uint256 limit = bonded.limitOf(id);
        bool below = BAG - sold < limit;
        assertEq(bonded.canSlash(id), below);
        assertEq(bonded.canUnlock(id), !below && block.timestamp >= b.end);
        assertFalse(bonded.canSlash(id) && bonded.canUnlock(id));

        if (below) {
            uint256 supply = stake.totalSupply();
            vm.prank(reporter);
            bonded.slash(id);
            assertEq(stake.balanceOf(reporter) + (supply - stake.totalSupply()), b.amount);
        } else if (block.timestamp >= b.end) {
            bonded.unlock(id);
            assertEq(stake.balanceOf(creator), 100_000_000e18);
        }
        assertEq(stake.balanceOf(address(bonded)), below || block.timestamp >= b.end ? 0 : b.amount);
    }
}
