// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev Stand-in for Relay's RelayDepository (relayprotocol/relay-settlement, depository-evm):
///      depositErc20(depositor, token, amount, id) pulls `amount` from msg.sender. `refund` simulates the solver
///      refunding on the origin chain (to `refundTo`, which the wallet sets to the Out forwarder).
contract MockRelayDepository {
    struct Deposit {
        address depositor;
        address token;
        uint256 amount;
        bytes32 id;
        address from;
    }

    Deposit[] public deposits;
    /// @dev test knob: take less than asked (a malicious / buggy target)
    uint256 public shortBy;

    function setShortBy(uint256 s) external {
        shortBy = s;
    }

    function depositErc20(address depositor, address token, uint256 amount, bytes32 id) external {
        if (depositor == address(0)) depositor = msg.sender;
        uint256 take = amount - shortBy;
        IERC20(token).transferFrom(msg.sender, address(this), take);
        deposits.push(Deposit(depositor, token, take, id, msg.sender));
    }

    function count() external view returns (uint256) {
        return deposits.length;
    }

    function refund(address token, address to, uint256 amount) external {
        IERC20(token).transfer(to, amount);
    }
}

/// @dev Minimal HyperEVM trading pool with EclipsePool's deposit ABI (test/bridge/HyperBridgeEclipse.t.sol runs the
///      bridge against the real EclipsePool)
contract MockHyperPool {
    IERC20 public immutable usdc;
    mapping(address => uint256) public balanceOf;
    bool public reject;

    constructor(IERC20 usdc_) {
        usdc = usdc_;
    }

    function setReject(bool r) external {
        reject = r;
    }

    function deposit(address account, uint256 amount) external {
        require(!reject, "pool closed");
        usdc.transferFrom(msg.sender, address(this), amount);
        balanceOf[account] += amount;
    }

    /// alias-authorised withdrawal to an arbitrary address (here: a HyperBridge Out forwarder); auth is the pool's job
    function withdrawTo(address account, uint256 amount, address to) external {
        balanceOf[account] -= amount;
        usdc.transfer(to, amount);
    }
}
