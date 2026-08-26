// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Inner frame. Deployed with consume_user_resource_percent = 100 and a
/// DIFFERENT origin account than ProbeOuter, so Energy charged to its own origin
/// is distinguishable from Energy charged to the outer contract's origin.
///
/// Cost is dominated by a tunable keccak loop rather than fresh SSTOREs, because
/// Nile's sponsor Energy budget is small and a cold SSTORE alone would exhaust it.
contract ProbeInner {
    uint256 public sink = 1;

    function burn(uint256 n) external {
        bytes32 h = bytes32(sink);
        for (uint256 i = 0; i < n; ++i) {
            h = keccak256(abi.encode(h, i));
        }
        sink = uint256(h) | 1;
    }
}

/// @notice Entry frame. Deployed with consume_user_resource_percent = 0, origin
/// ENERGY_SPONSOR. Holds no state of its own, so essentially all of the Energy in
/// a run() call belongs to the inner frame.
contract ProbeOuter {
    ProbeInner public immutable inner;

    constructor(ProbeInner inner_) {
        inner = inner_;
    }

    function run(uint256 n) external {
        inner.burn(n);
    }
}
