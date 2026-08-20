# Muun bridge vault PoC bundle

Files:

- `contracts/MuunUSDTVault.sol` — prefunded USDT vault with one reservation entry per swap.
- `contracts/RecoveryPaymaster.sol` — narrow ERC-4337 v0.9 emergency paymaster.
- `contracts/MockUSDT.sol` — 6-decimal test token for Platåberget.
- `IMPLEMENTATION_PLAN.md` — implementation and end-to-end test specification.

Target testnet:

- RPC: `https://rpc.plataberget.ethpandaops.io`
- Chain ID: `7091047534`

The contracts are reference/PoC code, not audited production contracts.
