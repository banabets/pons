// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

contract MockERC20 {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(string memory n, string memory s) {
        name = n;
        symbol = s;
    }

    function mint(address to, uint256 a) external {
        totalSupply += a;
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external virtual returns (bool) {
        _move(msg.sender, to, a);
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external virtual returns (bool) {
        uint256 al = allowance[f][msg.sender];
        if (al != type(uint256).max) {
            require(al >= a, "allowance");
            allowance[f][msg.sender] = al - a;
        }
        _move(f, to, a);
        return true;
    }

    function burn(uint256 a) external {
        require(balanceOf[msg.sender] >= a, "balance");
        balanceOf[msg.sender] -= a;
        totalSupply -= a;
    }

    function _move(address f, address to, uint256 a) internal virtual {
        require(balanceOf[f] >= a, "balance");
        balanceOf[f] -= a;
        balanceOf[to] += a;
    }
}

/// Stake token that takes 3% on every transfer, to prove short deposits are rejected.
contract FeeOnTransferERC20 is MockERC20 {
    constructor() MockERC20("Fee", "FEE") {}

    function _move(address f, address to, uint256 a) internal override {
        require(balanceOf[f] >= a, "balance");
        uint256 fee = (a * 3) / 100;
        balanceOf[f] -= a;
        balanceOf[to] += a - fee;
        totalSupply -= fee;
    }
}

contract MockPonsToken is MockERC20 {
    address public deployer;
    address public launchFactory;

    constructor(address deployer_, address factory_) MockERC20("Launch", "LAUNCH") {
        deployer = deployer_;
        launchFactory = factory_;
    }
}

/// Mimics a Pons factory: getLaunchedToken returns a struct whose first word is the token,
/// or all zeros for tokens it did not launch.
contract MockPonsFactory {
    struct Launched {
        address token;
        address pool;
        address creator;
        uint256 extra;
    }

    mapping(address => Launched) internal _l;

    function register(address token, address creator) external {
        _l[token] = Launched(token, address(0xBEEF), creator, 1);
    }

    function getLaunchedToken(address token) external view returns (Launched memory) {
        return _l[token];
    }
}

/// A token that tries to re-enter the bond contract when its balance is read.
contract ReentrantStake is MockERC20 {
    address public target;
    bytes public payload;

    constructor() MockERC20("Re", "RE") {}

    function arm(address t, bytes calldata p) external {
        target = t;
        payload = p;
    }

    function _move(address f, address to, uint256 a) internal override {
        super._move(f, to, a);
        if (target != address(0)) {
            (bool ok, bytes memory ret) = target.call(payload);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
    }
}
