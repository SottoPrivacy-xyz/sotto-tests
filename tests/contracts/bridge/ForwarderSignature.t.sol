// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {BridgeBase} from "../../src/bridge/BridgeBase.sol";
import {HyperBridge} from "../../src/bridge/HyperBridge.sol";
import {OneTimeForwarder} from "../../src/bridge/OneTimeForwarder.sol";
import {ISottoHyperPool} from "../../src/bridge/ISottoHyperPool.sol";
import {MockERC20} from "../mocks/Mocks.sol";
import {MockRelayDepository, MockHyperPool} from "./BridgeMocks.sol";

/// ERC-1271 of the Out forwarders: only the one-time signer, only a Relay withdrawal back to the forwarder itself.
contract ForwarderSignatureTest is Test {
    bytes4 constant MAGIC = 0x1626ba7e;
    bytes4 constant INVALID = 0xffffffff;
    address constant ALIAS = address(0xA11A5);
    uint256 constant SIGNER_PK = 0x5161E7;

    MockERC20 usdc;
    MockHyperPool pool;
    MockRelayDepository relay;
    HyperBridge bridge;
    address keeper = makeAddr("keeper");
    address attacker = makeAddr("attacker");
    address fallbackAddr = makeAddr("fallback");

    BridgeBase.Out o;
    address fwd;

    function setUp() public {
        vm.chainId(999);
        vm.warp(1_800_000_000);
        usdc = new MockERC20("USDC", "USDC");
        pool = new MockHyperPool(IERC20(address(usdc)));
        relay = new MockRelayDepository();
        bridge = _testHyperBridge(ISottoHyperPool(address(pool))); // test deployment
        _allowTarget(address(relay)); // test deployment: the Relay depository is an allowed bridge target
        o = BridgeBase.Out(999, address(usdc), 50e6, 0.05e6, vm.addr(SIGNER_PK), uint64(block.timestamp + 20 minutes), fallbackAddr, keccak256(_sink()));
        fwd = bridge.outAddress(o);
    }

    // ------------------------------------------------------------------ helpers

    function _sink() internal pure returns (bytes memory) {
        return abi.encode(bytes32(uint256(uint160(ALIAS))));
    }

    function _forward() internal {
        usdc.mint(fwd, 50.05e6);
        bytes memory data = abi.encodeCall(MockRelayDepository.depositErc20, (fwd, address(usdc), 50e6, bytes32("order")));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER_PK, bridge.forwardDigest(fwd, address(relay), data));
        vm.prank(keeper);
        bridge.forward(o, address(relay), data, abi.encodePacked(r, s, v));
    }

    function _lc(address a) internal pure returns (string memory) {
        return vm.toLowercase(vm.toString(a));
    }

    /// json-stable-stringify of Relay's withdrawal object (keys sorted, no whitespace)
    function _msg(string memory chain, string memory op, address owner, address recipient, string memory extra)
        internal
        view
        returns (bytes memory)
    {
        return bytes(
            string.concat(
                '{"additionalData":{"depositId":"0x01","path":[1,{"recipient":"', _lc(attacker), '"}]},',
                '"amount":"49900000","chainId":"', chain, '","currency":"', _lc(address(usdc)), '","nonce":"0x2a",',
                '"operation":"', op, '","owner":"', vm.toString(owner), '","ownerChainId":"', chain, '",',
                '"recipient":"', _lc(recipient), '"', extra, "}"
            )
        );
    }

    function _good() internal view returns (bytes memory) {
        return _msg("hyperevm", "withdrawal", fwd, fwd, "");
    }

    /// what the wallet hands Relay as the depositor's signature
    function _sig(uint256 pk, BridgeBase.Out memory out, bytes memory message) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, MessageHashUtils.toEthSignedMessageHash(sha256(message)));
        return abi.encode(out, message, abi.encodePacked(r, s, v));
    }

    /// what Relay's oracle asks: isValidSignature(EIP-191 hash of the raw digest, signature)
    function _ask(bytes memory message, bytes memory signature) internal view returns (bytes4) {
        return OneTimeForwarder(payable(fwd)).isValidSignature(MessageHashUtils.toEthSignedMessageHash(sha256(message)), signature);
    }

    // ------------------------------------------------------------------ accepted

    function test_signerApprovesRelayWithdrawalBackToTheForwarder() public {
        _forward();
        bytes memory m = _good();
        assertEq(_ask(m, _sig(SIGNER_PK, o, m)), MAGIC, "EIP-191 hash");
        assertEq(OneTimeForwarder(payable(fwd)).isValidSignature(sha256(m), _sig(SIGNER_PK, o, m)), MAGIC, "raw digest");
    }

    function test_withdrawnFundsEndInTheAlias() public {
        _forward();
        bytes memory m = _good();
        assertEq(_ask(m, _sig(SIGNER_PK, o, m)), MAGIC);
        relay.refund(address(usdc), fwd, 49.9e6); // Relay executes the withdrawal to the recipient = the forwarder
        bridge.refund(o, _sink());
        assertEq(pool.balanceOf(ALIAS), 49.85e6, "only path out: the bound sink");
    }

    function test_nestedRecipientInsideAdditionalDataIsIgnored() public {
        // _msg always carries a nested "recipient" = attacker in additionalData: only the top-level one counts
        _forward();
        bytes memory m = _good();
        assertEq(_ask(m, _sig(SIGNER_PK, o, m)), MAGIC);
    }

    function test_unknownTopLevelFieldsAreAllowed() public {
        // control for the negative tests below: extra fields Relay may add do not matter, only the checked four
        _forward();
        bytes memory m = _msg("hyperevm", "withdrawal", fwd, fwd, ',"zz":{"a":["}",","]},"zzz":null');
        assertEq(_ask(m, _sig(SIGNER_PK, o, m)), MAGIC);
    }

    function test_relayChainSlugs() public {
        assertEq(bridge.relayChainSlug(), "hyperevm");
        vm.chainId(99901);
        assertEq(bridge.relayChainSlug(), "elysium");
        vm.chainId(1);
        assertEq(bridge.relayChainSlug(), "", "no withdrawals approved on any other chain");
    }

    function test_relayDigestVectorMatchesClient() public pure {
        // same string and digest as packages/client/test/bridge.test.ts ("relay withdrawal message")
        bytes memory m = bytes(
            '{"amount":"49900000","chainId":"hyperevm","currency":"0xb88339cb7199b77e23db6e890353e22632ba630f","nonce":"0x2a","operation":"withdrawal","owner":"0x00000000000000000000000000000000000b0b0b","ownerChainId":"hyperevm","recipient":"0x00000000000000000000000000000000000b0b0b"}'
        );
        assertEq(sha256(m), 0xb5915b4c081d8374b67653466894db36ad594c4f23e3f65f68269403e6ec0dbd);
    }

    // ------------------------------------------------------------------ refused

    function test_refusedBeforeForward() public {
        bytes memory m = _good();
        assertEq(fwd.code.length, 0);
        vm.etch(fwd, address(new OneTimeForwarderAt(address(bridge))).code); // even with code there, nothing to withdraw
        assertEq(_askAs(m, _sig(SIGNER_PK, o, m)), INVALID);
    }

    function test_refusedForAnyOtherSigner() public {
        _forward();
        bytes memory m = _good();
        assertEq(_ask(m, _sig(0xBAD, o, m)), INVALID);
    }

    function test_refusedForRecipientOtherThanTheForwarder() public {
        _forward();
        bytes memory m = _msg("hyperevm", "withdrawal", fwd, attacker, "");
        assertEq(_ask(m, _sig(SIGNER_PK, o, m)), INVALID, "even with the real signer's signature");
    }

    function test_refusedForAnotherOwner() public {
        _forward();
        bytes memory m = _msg("hyperevm", "withdrawal", attacker, fwd, "");
        assertEq(_ask(m, _sig(SIGNER_PK, o, m)), INVALID);
    }

    function test_refusedForOtherOperationsAndChains() public {
        _forward();
        bytes memory m = _msg("hyperevm", "transfer", fwd, fwd, "");
        assertEq(_ask(m, _sig(SIGNER_PK, o, m)), INVALID, "operation");
        m = _msg("base", "withdrawal", fwd, fwd, "");
        assertEq(_ask(m, _sig(SIGNER_PK, o, m)), INVALID, "another chain (the forwarder address is nobody's there)");
        m = _msg("elysium", "withdrawal", fwd, fwd, "");
        assertEq(_ask(m, _sig(SIGNER_PK, o, m)), INVALID, "the other bridge chain");
    }

    function test_refusedForDuplicateOrEscapedKeys() public {
        _forward();
        bytes memory m = _msg("hyperevm", "withdrawal", fwd, fwd, string.concat(',"recipient":"', _lc(attacker), '"'));
        assertEq(_ask(m, _sig(SIGNER_PK, o, m)), INVALID, "duplicate recipient (JSON.parse keeps the last)");
        m = _msg("hyperevm", "withdrawal", fwd, fwd, string.concat(',"recip\\u0069ent":"', _lc(attacker), '"'));
        assertEq(_ask(m, _sig(SIGNER_PK, o, m)), INVALID, "escaped key aliasing recipient");
        m = bytes(string.concat(string(_good()), " "));
        assertEq(_ask(m, _sig(SIGNER_PK, o, m)), INVALID, "not canonical");
        m = bytes('{"operation":"withdrawal"}');
        assertEq(_ask(m, _sig(SIGNER_PK, o, m)), INVALID, "fields missing");
    }

    function test_refusedForAnyOtherHash() public {
        _forward();
        bytes memory m = _good();
        bytes memory s = _sig(SIGNER_PK, o, m);
        // e.g. a USDC permit / transferWithAuthorization or Permit2 digest with this forwarder as owner
        bytes32 permit = keccak256(abi.encode("permit", fwd, attacker, uint256(50e6)));
        assertEq(OneTimeForwarder(payable(fwd)).isValidSignature(permit, s), INVALID);
        // the signer signing the foreign digest directly does not help either
        (uint8 v, bytes32 r, bytes32 ss) = vm.sign(SIGNER_PK, permit);
        assertEq(OneTimeForwarder(payable(fwd)).isValidSignature(permit, abi.encodePacked(r, ss, v)), INVALID, "raw 65-byte sig");
        assertEq(OneTimeForwarder(payable(fwd)).isValidSignature(permit, abi.encode(o, m, abi.encodePacked(r, ss, v))), INVALID);
    }

    function testFuzz_onlyTheMessageHash(bytes32 h) public {
        _forward();
        bytes memory m = _good();
        vm.assume(h != sha256(m) && h != MessageHashUtils.toEthSignedMessageHash(sha256(m)));
        assertEq(OneTimeForwarder(payable(fwd)).isValidSignature(h, _sig(SIGNER_PK, o, m)), INVALID);
    }

    function test_refusedForAnotherTransfersStruct() public {
        _forward();
        BridgeBase.Out memory other = o;
        other.amount = 1; // a different (unforwarded) transfer signed by the same key
        bytes memory m = _good();
        assertEq(_ask(m, _sig(SIGNER_PK, other, m)), INVALID);
    }

    function test_factoryRefusesDirectCallersAndMalformedInput() public {
        _forward();
        bytes memory m = _good();
        bytes memory s = _sig(SIGNER_PK, o, m);
        vm.prank(attacker);
        assertEq(bridge.forwarderSignature(MessageHashUtils.toEthSignedMessageHash(sha256(m)), s), INVALID, "caller is not the forwarder");
        assertEq(OneTimeForwarder(payable(fwd)).isValidSignature(bytes32(0), hex"1234"), INVALID, "garbage does not revert");
    }

    function test_inForwardersNeverSign() public {
        BridgeBase.In memory i = BridgeBase.In(999, address(usdc), 1e6, 0, uint64(block.timestamp + 1 days), fallbackAddr, keccak256(_sink()));
        address inFwd = bridge.inAddress(i);
        usdc.mint(inFwd, 2e6);
        bridge.complete(i, _sink()); // deploys it
        _forward();
        bytes memory m = _msg("hyperevm", "withdrawal", inFwd, inFwd, "");
        assertEq(OneTimeForwarder(payable(inFwd)).isValidSignature(MessageHashUtils.toEthSignedMessageHash(sha256(m)), _sig(SIGNER_PK, o, m)), INVALID);
    }

    function _askAs(bytes memory message, bytes memory signature) internal view returns (bytes4) {
        return OneTimeForwarderAt(payable(fwd)).isValidSignature(MessageHashUtils.toEthSignedMessageHash(sha256(message)), signature);
    }
}

/// @dev a forwarder-shaped contract pointing at the bridge, etched at the predicted address before any forward
contract OneTimeForwarderAt {
    address immutable factory;

    constructor(address f) {
        factory = f;
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        return BridgeBase(factory).forwarderSignature(hash, signature);
    }
}
