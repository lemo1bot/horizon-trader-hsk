// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title MockERC20 — faucet-mintable test token for the HSK testnet / local demo economy.
/// @notice NOT a real asset. Anyone can mint up to `faucetCap` per call so judges and
///         users can fund themselves without a real faucet dependency.
contract MockERC20 {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    uint256 public immutable faucetCap;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event Faucet(address indexed to, uint256 amount);

    constructor(string memory _name, string memory _symbol, uint256 _faucetCap) {
        name = _name;
        symbol = _symbol;
        faucetCap = _faucetCap;
    }

    function faucet(uint256 amount) external {
        require(amount <= faucetCap, "exceeds faucet cap");
        _mint(msg.sender, amount);
        emit Faucet(msg.sender, amount);
    }

    function mint(address to, uint256 amount) external {
        // Test token: unrestricted mint helper used by deploy/demo scripts to seed liquidity.
        _mint(to, amount);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        require(allowed >= amount, "allowance");
        if (allowed != type(uint256).max) {
            allowance[from][msg.sender] = allowed - amount;
        }
        _transfer(from, to, amount);
        return true;
    }

    function _transfer(address from, address to, uint256 amount) internal {
        require(to != address(0), "zero address");
        require(balanceOf[from] >= amount, "balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }

    function _mint(address to, uint256 amount) internal {
        totalSupply += amount;
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }
}
