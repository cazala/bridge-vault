// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { ECDSA } from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import { IERC165 } from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

import { IPaymaster } from "account-abstraction/interfaces/IPaymaster.sol";
import { IEntryPoint } from "account-abstraction/interfaces/IEntryPoint.sol";
import { IStakeManager } from "account-abstraction/interfaces/IStakeManager.sol";
import { PackedUserOperation } from "account-abstraction/interfaces/PackedUserOperation.sol";
import { _packValidationData, SIG_VALIDATION_FAILED } from "account-abstraction/core/Helpers.sol";

/// @title MuunUSDTVault
/// @notice Prefunded USDT vault for adaptor-signature atomic swaps, which is also the ERC-4337
///         paymaster that sponsors its own emergency exits.
///
/// @dev The contract holds USDT and ETH. `lock` refuses to open a swap unless the ETH needed to
///      sponsor that swap's emergency exit is already held by the contract, and every ETH exit
///      path is gated so it cannot be withdrawn out from under a live reservation. Entering a
///      swap is therefore proof that its emergency exit is funded.
contract MuunUSDTVault is IPaymaster {
    using SafeERC20 for IERC20;

    // --- errors -----------------------------------------------------------------------------

    error NotOwner();
    error ZeroAddress();
    error ZeroAmount();
    error InvalidExpiry();
    error ReservationExists();
    error InvalidReservation();
    error ReservationExpired();
    error ReservationNotExpired();
    error InsufficientFreeLiquidity();

    error InvalidEntryPointInterface(address entryPoint, bytes4 interfaceId);
    error InvalidConfig();
    error NotFromEntryPoint(address caller);
    error ValueOverflow();
    error NotStaked();
    error SponsorshipUnderfunded(uint256 required, uint256 available);
    error SponsorshipInUse(uint256 inFlight);
    error TopUpNotDue(uint256 dueAt);
    error NothingToTopUp();
    error InsufficientEth();
    error EthTransferFailed();
    error UnsupportedCall();

    // --- events -----------------------------------------------------------------------------

    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event Locked(bytes32 indexed swapId, address indexed claimant, uint256 amount, uint48 expiry);
    event Redeemed(
        bytes32 indexed swapId,
        address indexed claimant,
        address indexed recipient,
        uint256 amount,
        bool relayed
    );
    event Refunded(bytes32 indexed swapId, address indexed claimant, uint256 amount);

    event ToppedUp(address indexed caller, uint256 moved, uint256 depositAfter);
    event TopUpRewarded(address indexed caller, uint256 bounty);
    event EthWithdrawn(address indexed to, uint256 amount, bool fromDeposit);
    event SponsorshipUsed(bytes32 indexed swapId, address indexed claimant);

    // --- EIP-712 ----------------------------------------------------------------------------

    bytes32 public constant CLAIM_TYPEHASH =
        keccak256("Claim(bytes32 swapId,uint256 amount,address recipient,uint48 expiry)");
    bytes32 private constant EIP712_DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );
    bytes32 private constant NAME_HASH = keccak256("Muun USDT Vault");
    bytes32 private constant VERSION_HASH = keccak256("1");

    // --- packed accounting layout -----------------------------------------------------------

    /// bits [127:0]   reserved USDT + 1  (kept non-zero so the slot is never re-created)
    /// bits [191:128] live reservation count
    /// bits [239:192] heartbeat: timestamp of the last `lock`
    uint256 private constant RESERVED_MASK = type(uint128).max;
    uint256 private constant INFLIGHT_MASK = type(uint64).max;
    uint256 private constant HEARTBEAT_MASK = type(uint48).max;
    uint256 private constant INFLIGHT_SHIFT = 128;
    uint256 private constant HEARTBEAT_SHIFT = 192;

    // --- exit call shape --------------------------------------------------------------------

    bytes4 private constant EXECUTE_SELECTOR = bytes4(keccak256("execute(address,uint256,bytes)"));
    uint256 private constant EXIT_CALLDATA_LEN = 292;
    uint256 private constant EXIT_INNER_OFFSET = 0x60;
    uint256 private constant EXIT_INNER_LEN = 132;
    uint256 private constant DELEGATION_LEN = 23;

    /// Rejection reason codes returned by `sponsorshipRejection`.
    uint8 public constant REJECT_NONE = 0;
    uint8 public constant REJECT_MAX_COST = 1;
    uint8 public constant REJECT_NONCE = 2;
    uint8 public constant REJECT_CALLDATA = 3;
    uint8 public constant REJECT_RESERVATION = 4;
    uint8 public constant REJECT_GAS_CAP = 5;
    uint8 public constant REJECT_DELEGATE = 6;

    // --- configuration ----------------------------------------------------------------------

    struct Config {
        address token;
        address owner;
        IEntryPoint entryPoint;
        address accountImplementation;
        uint256 maxSponsoredFeePerGas;
        uint256 preVerificationGasCap;
        uint256 verificationGasLimitCap;
        uint256 callGasLimitCap;
        uint256 paymasterVerificationGasLimitCap;
        uint256 maxPriorityFeePerGasCap;
        uint256 topUpInterval;
        uint256 topUpBounty;
    }

    IERC20 public immutable token;
    address public immutable owner;
    IEntryPoint public immutable entryPoint;

    /// The only EIP-7702 delegate whose code may interpret a sponsored exit call.
    address public immutable accountImplementation;

    /// Sum of the four gas caps below. `EMERGENCY_EXIT_COST = EXIT_GAS_ENVELOPE * MAX_SPONSORED_FEE_PER_GAS`.
    uint256 public immutable EXIT_GAS_ENVELOPE;
    uint256 public immutable MAX_SPONSORED_FEE_PER_GAS;
    uint256 public immutable EMERGENCY_EXIT_COST;

    uint256 public immutable PRE_VERIFICATION_GAS_CAP;
    uint256 public immutable VERIFICATION_GAS_LIMIT_CAP;
    uint256 public immutable CALL_GAS_LIMIT_CAP;
    uint256 public immutable PAYMASTER_VERIFICATION_GAS_LIMIT_CAP;
    uint256 public immutable MAX_PRIORITY_FEE_PER_GAS_CAP;

    uint256 public immutable TOPUP_INTERVAL;
    uint256 public immutable TOPUP_BOUNTY;

    // --- state ------------------------------------------------------------------------------

    uint256 private _reserves = 1;

    mapping(bytes32 swapId => bytes32 commitment) public reservations;

    constructor(Config memory c) {
        if (
            c.token == address(0) || c.owner == address(0) || address(c.entryPoint) == address(0)
                || c.accountImplementation == address(0)
        ) revert ZeroAddress();

        bytes4 id = type(IEntryPoint).interfaceId;
        if (!IERC165(address(c.entryPoint)).supportsInterface(id)) {
            revert InvalidEntryPointInterface(address(c.entryPoint), id);
        }

        uint256 envelope = c.preVerificationGasCap + c.verificationGasLimitCap
            + c.callGasLimitCap + c.paymasterVerificationGasLimitCap;
        uint256 cost = envelope * c.maxSponsoredFeePerGas;
        if (envelope == 0 || cost == 0 || c.topUpBounty > cost) revert InvalidConfig();

        token = IERC20(c.token);
        owner = c.owner;
        entryPoint = c.entryPoint;
        accountImplementation = c.accountImplementation;

        EXIT_GAS_ENVELOPE = envelope;
        MAX_SPONSORED_FEE_PER_GAS = c.maxSponsoredFeePerGas;
        EMERGENCY_EXIT_COST = cost;

        PRE_VERIFICATION_GAS_CAP = c.preVerificationGasCap;
        VERIFICATION_GAS_LIMIT_CAP = c.verificationGasLimitCap;
        CALL_GAS_LIMIT_CAP = c.callGasLimitCap;
        PAYMASTER_VERIFICATION_GAS_LIMIT_CAP = c.paymasterVerificationGasLimitCap;
        MAX_PRIORITY_FEE_PER_GAS_CAP = c.maxPriorityFeePerGasCap;

        TOPUP_INTERVAL = c.topUpInterval;
        TOPUP_BOUNTY = c.topUpBounty;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    receive() external payable { }

    // --- accounting views -------------------------------------------------------------------

    function reserved() public view returns (uint256) {
        return (_reserves & RESERVED_MASK) - 1;
    }

    function inFlight() public view returns (uint256) {
        return (_reserves >> INFLIGHT_SHIFT) & INFLIGHT_MASK;
    }

    /// @notice Timestamp of the last `lock`. Its staleness is what opens the paid `topUp` path.
    function heartbeat() public view returns (uint256) {
        return (_reserves >> HEARTBEAT_SHIFT) & HEARTBEAT_MASK;
    }

    function freeLiquidity() public view returns (uint256) {
        uint256 bal = token.balanceOf(address(this));
        uint256 r = reserved();
        return bal > r ? bal - r : 0;
    }

    /// @notice ETH the EntryPoint holds for this contract, spendable on sponsored exits.
    function sponsorshipDeposit() public view returns (uint256) {
        return entryPoint.balanceOf(address(this));
    }

    /// @notice ETH that must remain backing the live reservations.
    function requiredSponsorship() public view returns (uint256) {
        return inFlight() * EMERGENCY_EXIT_COST;
    }

    // --- USDT -------------------------------------------------------------------------------

    function deposit(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit Deposited(msg.sender, amount);
    }

    function withdraw(address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        uint256 bal = token.balanceOf(address(this));
        uint256 r = reserved();
        if (bal < amount || bal - amount < r) revert InsufficientFreeLiquidity();

        token.safeTransfer(to, amount);
        emit Withdrawn(to, amount);
    }

    // --- reservations -----------------------------------------------------------------------

    function lock(bytes32 swapId, address claimant, uint256 amount, uint48 expiry)
        external
        onlyOwner
    {
        if (claimant == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (expiry <= block.timestamp) revert InvalidExpiry();
        if (reservations[swapId] != bytes32(0)) revert ReservationExists();

        uint256 packed = _reserves;
        uint256 nextReservedPlusOne = (packed & RESERVED_MASK) + amount;
        uint256 nextInFlight = ((packed >> INFLIGHT_SHIFT) & INFLIGHT_MASK) + 1;
        if (nextReservedPlusOne > RESERVED_MASK || nextInFlight > INFLIGHT_MASK) {
            revert ValueOverflow();
        }
        if (token.balanceOf(address(this)) < nextReservedPlusOne - 1) {
            revert InsufficientFreeLiquidity();
        }

        // One read of the EntryPoint gives both the deposit and the staked flag. Sponsorship must
        // be usable as well as funded, so an unstaked paymaster cannot accept new swaps.
        IStakeManager.DepositInfo memory info = entryPoint.getDepositInfo(address(this));
        if (!info.staked) revert NotStaked();

        // One budget for the new swap, plus the standing reserve that pays for a permissionless
        // `topUp` after this contract's owner stops acting.
        uint256 required = (nextInFlight + 1) * EMERGENCY_EXIT_COST;
        uint256 available = address(this).balance + info.deposit;
        if (available < required) revert SponsorshipUnderfunded(required, available);

        reservations[swapId] = reservationCommitment(claimant, amount, expiry);
        _reserves = nextReservedPlusOne | (nextInFlight << INFLIGHT_SHIFT)
            | (uint256(uint48(block.timestamp)) << HEARTBEAT_SHIFT);

        emit Locked(swapId, claimant, amount, expiry);
    }

    function claimBySig(
        bytes32 swapId,
        uint256 amount,
        address recipient,
        uint48 expiry,
        bytes calldata signature
    ) external {
        if (recipient == address(0)) revert ZeroAddress();
        if (block.timestamp > expiry) revert ReservationExpired();

        address claimant = ECDSA.recover(claimDigest(swapId, amount, recipient, expiry), signature);
        _consumeReservation(swapId, claimant, amount, expiry);
        token.safeTransfer(recipient, amount);
        emit Redeemed(swapId, claimant, recipient, amount, true);
    }

    function claimSelf(bytes32 swapId, uint256 amount, address recipient, uint48 expiry) external {
        if (recipient == address(0)) revert ZeroAddress();
        if (block.timestamp > expiry) revert ReservationExpired();

        address claimant = msg.sender;
        _consumeReservation(swapId, claimant, amount, expiry);
        token.safeTransfer(recipient, amount);
        emit Redeemed(swapId, claimant, recipient, amount, false);
    }

    /// @notice Release an expired reservation. Permissionless: claims already revert past expiry,
    ///         so there is no race, and a stalled owner must not be able to inflate `inFlight`
    ///         and block new locks forever.
    function refund(bytes32 swapId, address claimant, uint256 amount, uint48 expiry) external {
        if (block.timestamp <= expiry) revert ReservationNotExpired();
        _consumeReservation(swapId, claimant, amount, expiry);
        emit Refunded(swapId, claimant, amount);
    }

    function isReservation(bytes32 swapId, address claimant, uint256 amount, uint48 expiry)
        external
        view
        returns (bool)
    {
        return reservations[swapId] == reservationCommitment(claimant, amount, expiry);
    }

    function reservationCommitment(address claimant, uint256 amount, uint48 expiry)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(claimant, amount, expiry));
    }

    function claimDigest(bytes32 swapId, uint256 amount, address recipient, uint48 expiry)
        public
        view
        returns (bytes32)
    {
        bytes32 structHash =
            keccak256(abi.encode(CLAIM_TYPEHASH, swapId, amount, recipient, expiry));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)
            )
        );
    }

    function _consumeReservation(bytes32 swapId, address claimant, uint256 amount, uint48 expiry)
        internal
    {
        if (reservations[swapId] != reservationCommitment(claimant, amount, expiry)) {
            revert InvalidReservation();
        }
        delete reservations[swapId];

        uint256 packed = _reserves;
        // Checked arithmetic doubles as an assertion that the counters cannot underflow.
        uint256 nextReservedPlusOne = (packed & RESERVED_MASK) - amount;
        uint256 nextInFlight = ((packed >> INFLIGHT_SHIFT) & INFLIGHT_MASK) - 1;
        _reserves = nextReservedPlusOne | (nextInFlight << INFLIGHT_SHIFT)
            | (packed & (HEARTBEAT_MASK << HEARTBEAT_SHIFT));
    }

    // --- ETH ---------------------------------------------------------------------------------

    /// @notice Move staged ETH into the EntryPoint deposit until it covers every live
    ///         reservation. No-op when already covered.
    ///
    /// @dev The owner may call this at any time for free. Anyone else may call it once the
    ///      heartbeat has gone stale, and is paid `TOPUP_BOUNTY` — but only if the call actually
    ///      moved ETH, and only out of the standing reserve, never out of a reservation's budget.
    function topUp() external payable {
        uint256 required = requiredSponsorship();
        uint256 have = entryPoint.balanceOf(address(this));

        uint256 moved;
        if (have < required) {
            uint256 gap = required - have;
            uint256 bal = address(this).balance;
            moved = gap < bal ? gap : bal;
        }
        if (moved != 0) {
            entryPoint.depositTo{ value: moved }(address(this));
            have += moved;
        }
        emit ToppedUp(msg.sender, moved, have);

        if (msg.sender == owner) return;

        uint256 dueAt = heartbeat() + TOPUP_INTERVAL;
        if (block.timestamp <= dueAt) revert TopUpNotDue(dueAt);
        if (moved == 0) revert NothingToTopUp();

        uint256 bounty = TOPUP_BOUNTY;
        if (address(this).balance + have < required + bounty) {
            revert SponsorshipUnderfunded(required + bounty, address(this).balance + have);
        }

        (bool ok,) = msg.sender.call{ value: bounty }("");
        if (!ok) revert EthTransferFailed();
        emit TopUpRewarded(msg.sender, bounty);
    }

    /// @notice Withdraw ETH that is not backing a live reservation, from either pool.
    function withdrawETH(address payable to, uint256 amount, bool fromDeposit)
        external
        onlyOwner
    {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        uint256 bal = address(this).balance;
        uint256 dep = entryPoint.balanceOf(address(this));
        uint256 total = bal + dep;
        uint256 required = requiredSponsorship();
        if (total < amount || total - amount < required) {
            revert SponsorshipUnderfunded(required, total < amount ? 0 : total - amount);
        }

        if (fromDeposit) {
            if (dep < amount) revert InsufficientEth();
            entryPoint.withdrawTo(to, amount);
        } else {
            if (bal < amount) revert InsufficientEth();
            (bool ok,) = to.call{ value: amount }("");
            if (!ok) revert EthTransferFailed();
        }
        emit EthWithdrawn(to, amount, fromDeposit);
    }

    function addStake(uint32 unstakeDelaySec) external payable onlyOwner {
        entryPoint.addStake{ value: msg.value }(unstakeDelaySec);
    }

    /// @dev `unlockStake` clears the staked flag immediately, which would make bundlers drop
    ///      every pending exit. It is therefore only reachable when nothing is in flight.
    function unlockStake() external onlyOwner {
        uint256 n = inFlight();
        if (n != 0) revert SponsorshipInUse(n);
        entryPoint.unlockStake();
    }

    function withdrawStake(address payable to) external onlyOwner {
        uint256 n = inFlight();
        if (n != 0) revert SponsorshipInUse(n);
        entryPoint.withdrawStake(to);
    }

    // --- paymaster ---------------------------------------------------------------------------

    function validatePaymasterUserOp(
        PackedUserOperation calldata userOp,
        bytes32,
        uint256 maxCost
    ) external returns (bytes memory context, uint256 validationData) {
        if (msg.sender != address(entryPoint)) revert NotFromEntryPoint(msg.sender);

        (uint8 code, uint48 expiry, bytes32 swapId) = _screen(userOp, maxCost);
        if (code != REJECT_NONE) return ("", SIG_VALIDATION_FAILED);

        emit SponsorshipUsed(swapId, userOp.sender);
        return ("", _packValidationData(false, expiry, 0));
    }

    /// @dev Context is always empty, so the EntryPoint never calls this.
    function postOp(PostOpMode, bytes calldata, uint256, uint256) external view {
        if (msg.sender != address(entryPoint)) revert NotFromEntryPoint(msg.sender);
        revert UnsupportedCall();
    }

    /// @notice Preflight twin of the paymaster check. On chain a rejection only surfaces as
    ///         `AA34`; this returns which rule failed.
    function sponsorshipRejection(PackedUserOperation calldata userOp, uint256 maxCost)
        external
        view
        returns (uint8 code)
    {
        (code,,) = _screen(userOp, maxCost);
    }

    function _screen(PackedUserOperation calldata userOp, uint256 maxCost)
        private
        view
        returns (uint8 code, uint48 expiry, bytes32 swapId)
    {
        if (maxCost > EMERGENCY_EXIT_COST) return (REJECT_MAX_COST, 0, 0);

        // The EntryPoint bumps the nonce during validation, so pinning it to zero allows exactly
        // one sponsored operation per claimant, and `P` is fresh per swap.
        if (userOp.nonce != 0) return (REJECT_NONCE, 0, 0);

        if (!_withinGasCaps(userOp)) return (REJECT_GAS_CAP, 0, 0);
        if (_delegateOf(userOp.sender) != _expectedDelegation()) return (REJECT_DELEGATE, 0, 0);

        bytes calldata cd = userOp.callData;
        if (cd.length != EXIT_CALLDATA_LEN) return (REJECT_CALLDATA, 0, 0);
        if (bytes4(cd[0:4]) != EXECUTE_SELECTOR) return (REJECT_CALLDATA, 0, 0);
        if (uint256(bytes32(cd[4:36])) != uint256(uint160(address(this)))) {
            return (REJECT_CALLDATA, 0, 0);
        }
        if (uint256(bytes32(cd[36:68])) != 0) return (REJECT_CALLDATA, 0, 0);
        if (uint256(bytes32(cd[68:100])) != EXIT_INNER_OFFSET) return (REJECT_CALLDATA, 0, 0);
        if (uint256(bytes32(cd[100:132])) != EXIT_INNER_LEN) return (REJECT_CALLDATA, 0, 0);
        if (bytes4(cd[132:136]) != this.claimSelf.selector) return (REJECT_CALLDATA, 0, 0);

        // Decode the four argument words by hand rather than with abi.decode: a dirty upper byte
        // in the packed `recipient` or `expiry` word makes abi.decode *revert*, which surfaces as
        // FailedOpWithRevert and is penalised harder by bundlers than a graceful decline.
        bytes32 id = bytes32(cd[136:168]);
        uint256 amount = uint256(bytes32(cd[168:200]));
        uint256 recipientWord = uint256(bytes32(cd[200:232]));
        uint256 expiryWord = uint256(bytes32(cd[232:264]));
        if (recipientWord == 0 || recipientWord > type(uint160).max) return (REJECT_CALLDATA, 0, 0);
        if (expiryWord > type(uint48).max) return (REJECT_CALLDATA, 0, 0);

        // forge-lint: disable-next-line(unsafe-typecast) — range checked on the line above
        uint48 exp = uint48(expiryWord);
        if (reservations[id] != reservationCommitment(userOp.sender, amount, exp)) {
            return (REJECT_RESERVATION, 0, 0);
        }
        return (REJECT_NONE, exp, id);
    }

    function _withinGasCaps(PackedUserOperation calldata userOp) private view returns (bool) {
        uint256 accountGasLimits = uint256(userOp.accountGasLimits);
        if ((accountGasLimits >> 128) > VERIFICATION_GAS_LIMIT_CAP) return false;
        // forge-lint: disable-next-line(unsafe-typecast) — the low 128 bits are the field itself
        if (uint128(accountGasLimits) > CALL_GAS_LIMIT_CAP) return false;
        if (userOp.preVerificationGas > PRE_VERIFICATION_GAS_CAP) return false;
        if ((uint256(userOp.gasFees) >> 128) > MAX_PRIORITY_FEE_PER_GAS_CAP) return false;

        bytes calldata pmd = userOp.paymasterAndData;
        if (pmd.length < 52) return false;
        if (uint128(bytes16(pmd[20:36])) > PAYMASTER_VERIFICATION_GAS_LIMIT_CAP) return false;
        if (uint128(bytes16(pmd[36:52])) != 0) return false;
        return true;
    }

    function _expectedDelegation() private view returns (bytes23) {
        return bytes23(abi.encodePacked(hex"ef0100", accountImplementation));
    }

    /// @dev First 23 code bytes of `a`, which for an EIP-7702 account is `0xef0100 || delegate`.
    function _delegateOf(address a) private view returns (bytes23 d) {
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            mstore(ptr, 0)
            extcodecopy(a, ptr, 0, DELEGATION_LEN)
            d := mload(ptr)
        }
    }
}
