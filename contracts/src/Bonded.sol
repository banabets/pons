// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Bonded
/// @notice A Pons creator locks $PONSPAYS on their own launch. If their bag of the launched
///         token drops past the tier's limit before the bond is unlocked, anyone can slash it:
///         90% of the bond is burned and 10% goes to whoever slashed it.
///         If the creator keeps the bag until the lock ends, anyone can unlock it and the full
///         bond goes back to the creator.
/// @dev    The owner can only add or remove Pons factories and pause NEW bonds. The owner can
///         never move, return, or slash a bond, and can never block unlock or slash.
contract Bonded {
    // ---------------------------------------------------------------- types

    struct Tier {
        uint256 amount; // $PONSPAYS required
        uint64 duration; // seconds the bag must be held
        uint16 maxDropBps; // how far the bag may drop, in basis points of the snapshot
    }

    struct Bond {
        address creator;
        address token; // the launched token whose bag is watched
        uint256 amount; // $PONSPAYS actually received and locked
        uint256 snapshot; // creator's balance of `token` when bonding
        uint64 start;
        uint64 end;
        uint16 maxDropBps;
        uint8 tier;
        Status status;
    }

    enum Status {
        None,
        Active,
        Unlocked,
        Slashed
    }

    // ---------------------------------------------------------------- constants

    uint16 public constant BPS = 10_000;
    uint16 public constant REPORTER_BPS = 1_000; // 10% of a slashed bond goes to the slasher

    // ---------------------------------------------------------------- state

    IERC20Burnable public immutable stake; // $PONSPAYS
    Tier[3] internal _tiers; // 0 bronze, 1 silver, 2 gold. Fixed at deploy.

    address public owner;
    address public pendingOwner;
    bool public paused; // pauses new bonds only

    mapping(address factory => bool) public isFactory;
    mapping(address token => uint256) public activeBondOf; // bond id + 1, 0 = none

    Bond[] internal _bonds;
    uint256 private _lock = 1;

    // ---------------------------------------------------------------- events

    event BondCreated(
        uint256 indexed id,
        address indexed creator,
        address indexed token,
        uint8 tier,
        uint256 amount,
        uint256 snapshot,
        uint64 end
    );
    event Unlocked(uint256 indexed id, address indexed creator, address indexed token, uint256 amount);
    event Slashed(
        uint256 indexed id,
        address indexed creator,
        address indexed token,
        address reporter,
        uint256 burned,
        uint256 reward,
        uint256 balanceAtSlash
    );
    event FactorySet(address indexed factory, bool allowed);
    event PausedSet(bool paused);
    event OwnershipTransferStarted(address indexed from, address indexed to);
    event OwnershipTransferred(address indexed from, address indexed to);

    // ---------------------------------------------------------------- errors

    error NotOwner();
    error Paused();
    error Reentrancy();
    error BadTier();
    error UnknownFactory();
    error NotAPonsLaunch();
    error NotCreator();
    error AlreadyBonded();
    error EmptyBag();
    error ShortDeposit();
    error NotActive();
    error StillLocked();
    error BagBelowLimit();
    error BagIntact();
    error TransferFailed();

    // ---------------------------------------------------------------- modifiers

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    // ---------------------------------------------------------------- constructor

    constructor(IERC20Burnable stake_, Tier[3] memory tiers_, address[] memory factories, address owner_) {
        stake = stake_;
        for (uint256 i; i < 3; ++i) {
            Tier memory t = tiers_[i];
            if (t.amount == 0 || t.duration == 0 || t.maxDropBps == 0 || t.maxDropBps >= BPS) revert BadTier();
            _tiers[i] = t;
        }
        for (uint256 i; i < factories.length; ++i) {
            isFactory[factories[i]] = true;
            emit FactorySet(factories[i], true);
        }
        owner = owner_;
        emit OwnershipTransferred(address(0), owner_);
    }

    // ---------------------------------------------------------------- creator

    /// @notice Lock the tier's $PONSPAYS on `token`. Caller must be the token's Pons creator,
    ///         must have approved this contract for the tier amount, and must hold some of `token`.
    function bond(address token, uint8 tierId) external nonReentrant returns (uint256 id) {
        if (paused) revert Paused();
        if (tierId >= 3) revert BadTier();
        _checkPonsLaunch(token);
        if (IPonsToken(token).deployer() != msg.sender) revert NotCreator();
        if (activeBondOf[token] != 0) revert AlreadyBonded();

        Tier memory t = _tiers[tierId];

        // Measure what actually arrives, in case the stake token ever takes a fee on transfer.
        uint256 before = stake.balanceOf(address(this));
        _safeTransferFrom(stake, msg.sender, address(this), t.amount);
        uint256 received = stake.balanceOf(address(this)) - before;
        if (received < t.amount) revert ShortDeposit();

        // Snapshot AFTER the deposit: if the launch is $PONSPAYS itself, the bond must not count
        // as part of the bag, or the creator would start the bond already under the limit.
        uint256 snapshot = IERC20Burnable(token).balanceOf(msg.sender);
        if (snapshot == 0) revert EmptyBag();

        id = _bonds.length;
        uint64 start = uint64(block.timestamp);
        uint64 end = start + t.duration;
        _bonds.push(
            Bond({
                creator: msg.sender,
                token: token,
                amount: received,
                snapshot: snapshot,
                start: start,
                end: end,
                maxDropBps: t.maxDropBps,
                tier: tierId,
                status: Status.Active
            })
        );
        activeBondOf[token] = id + 1;

        emit BondCreated(id, msg.sender, token, tierId, received, snapshot, end);
    }

    // ---------------------------------------------------------------- anyone

    /// @notice Return a bond to its creator once the lock is over and the bag is still intact.
    ///         Anyone can call it; the bond always goes to the creator.
    /// @dev    The bag must still be above the limit at the moment of unlocking. A creator who
    ///         sells before their bond is back can still be slashed, so: unlock first, then sell.
    function unlock(uint256 id) external nonReentrant {
        Bond storage b = _active(id);
        if (block.timestamp < b.end) revert StillLocked();
        if (_isBelowLimit(b)) revert BagBelowLimit();

        b.status = Status.Unlocked;
        delete activeBondOf[b.token];

        _safeTransfer(stake, b.creator, b.amount);
        emit Unlocked(id, b.creator, b.token, b.amount);
    }

    /// @notice Slash a bond whose creator's bag dropped past the limit. 90% burned, 10% to caller.
    function slash(uint256 id) external nonReentrant {
        Bond storage b = _active(id);
        uint256 bal = IERC20Burnable(b.token).balanceOf(b.creator);
        if (bal >= _limit(b)) revert BagIntact();

        b.status = Status.Slashed;
        delete activeBondOf[b.token];

        uint256 reward = (b.amount * REPORTER_BPS) / BPS;
        uint256 burned = b.amount - reward;

        stake.burn(burned);
        _safeTransfer(stake, msg.sender, reward);
        emit Slashed(id, b.creator, b.token, msg.sender, burned, reward, bal);
    }

    // ---------------------------------------------------------------- views

    function tiers(uint8 tierId) external view returns (Tier memory) {
        if (tierId >= 3) revert BadTier();
        return _tiers[tierId];
    }

    function bondCount() external view returns (uint256) {
        return _bonds.length;
    }

    function getBond(uint256 id) external view returns (Bond memory) {
        return _bonds[id];
    }

    /// @notice Bonds in [from, from + count), for the site and the bot.
    function getBonds(uint256 from, uint256 count) external view returns (Bond[] memory out) {
        uint256 n = _bonds.length;
        if (from >= n) return out;
        if (count > n - from) count = n - from;
        out = new Bond[](count);
        for (uint256 i; i < count; ++i) {
            out[i] = _bonds[from + i];
        }
    }

    /// @notice Balance of the launched token the creator must stay at or above.
    function limitOf(uint256 id) external view returns (uint256) {
        return _limit(_bonds[id]);
    }

    /// @notice True if `slash(id)` would succeed right now.
    function canSlash(uint256 id) external view returns (bool) {
        Bond storage b = _bonds[id];
        return b.status == Status.Active && _isBelowLimit(b);
    }

    /// @notice True if `unlock(id)` would succeed right now.
    function canUnlock(uint256 id) external view returns (bool) {
        Bond storage b = _bonds[id];
        return b.status == Status.Active && block.timestamp >= b.end && !_isBelowLimit(b);
    }

    // ---------------------------------------------------------------- owner

    function setFactory(address factory, bool allowed) external onlyOwner {
        isFactory[factory] = allowed;
        emit FactorySet(factory, allowed);
    }

    function setPaused(bool p) external onlyOwner {
        paused = p;
        emit PausedSet(p);
    }

    function transferOwnership(address to) external onlyOwner {
        pendingOwner = to;
        emit OwnershipTransferStarted(owner, to);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    // ---------------------------------------------------------------- internal

    function _active(uint256 id) internal view returns (Bond storage b) {
        if (id >= _bonds.length) revert NotActive();
        b = _bonds[id];
        if (b.status != Status.Active) revert NotActive();
    }

    function _limit(Bond storage b) internal view returns (uint256) {
        // Round up so a bag exactly at the limit is safe and anything under it is not.
        return (b.snapshot * (BPS - b.maxDropBps) + BPS - 1) / BPS;
    }

    function _isBelowLimit(Bond storage b) internal view returns (bool) {
        return IERC20Burnable(b.token).balanceOf(b.creator) < _limit(b);
    }

    /// @dev The token must name an allowed Pons factory, and that factory must confirm it launched
    ///      this exact token. Pons factories return a struct whose first word is the token address,
    ///      and all zeros for a token they did not launch.
    function _checkPonsLaunch(address token) internal view {
        if (token.code.length == 0) revert NotAPonsLaunch();
        address factory;
        try IPonsToken(token).launchFactory() returns (address f) {
            factory = f;
        } catch {
            revert NotAPonsLaunch();
        }
        if (!isFactory[factory]) revert UnknownFactory();

        (bool ok, bytes memory ret) =
            factory.staticcall(abi.encodeWithSelector(IPonsFactory.getLaunchedToken.selector, token));
        if (!ok || ret.length < 32) revert NotAPonsLaunch();
        address launched;
        assembly {
            launched := mload(add(ret, 32))
        }
        if (launched != token) revert NotAPonsLaunch();
    }

    function _safeTransfer(IERC20Burnable t, address to, uint256 amount) internal {
        (bool ok, bytes memory ret) = address(t).call(abi.encodeWithSelector(t.transfer.selector, to, amount));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
    }

    function _safeTransferFrom(IERC20Burnable t, address from, address to, uint256 amount) internal {
        (bool ok, bytes memory ret) =
            address(t).call(abi.encodeWithSelector(t.transferFrom.selector, from, to, amount));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
    }
}

interface IERC20Burnable {
    function balanceOf(address) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function burn(uint256 amount) external;
}

interface IPonsToken {
    function deployer() external view returns (address);
    function launchFactory() external view returns (address);
}

interface IPonsFactory {
    function getLaunchedToken(address token) external view returns (address);
}
