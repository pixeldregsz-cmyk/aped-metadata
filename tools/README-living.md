# Living metadata layer

`living/<tokenId>` (1–444) is each ape's living record: canonical art and
traits from the published `metadata/<id>` files, locked rarity, and — for
minted apes — owner, ERC-6551 wallet, ERC-8004 agentId, MCP endpoint,
held days, Valid8 Founding Agent badge, and events. Gen-0 stage is
`Adult`; Cub/Juvenile/Adult growth stages apply to Gen-1. Canonical art
never changes; `currentLook`/`closet` start empty and layer on top
(BUILD-BOOK closet/growth law).

It is a **static snapshot** (`snapshotAt` in every record), not a live
feed. Regenerate to refresh:

```
node tools/generate-living.mjs          # default RPC https://base.drpc.org
APED_RPC=https://mainnet.base.org node tools/generate-living.mjs
node tools/test-living.mjs              # assertions + idempotence re-run
```

Generator inputs, all real data, no transactions/signatures/spending:

- `metadata/<id>` in this repo (name, traits, canonical image)
- `tools/rarity-444.json` — locked rarity table (2026-11-17)
- `tools/valid8-founding.json` — Valid8 Founding badges/scores (read 2026-12-13)
- Base chain reads against v3 `0x8baf3fe97cbffa5c4055b77a71de4194c55a8121`:
  `totalMinted()`, `ownerOf` for all 444 (minted set discovered, not
  hardcoded; count must equal `totalMinted` or the run refuses to write),
  `agentIdOf`, `tokenAccount` — via Multicall3 `aggregate3`, 100 reads per
  request, paced (`APED_RPC_PACE_MS`, default 350). Unpaced batch-of-3
  probing drew free-tier 429s from dRPC and PublicNode on 2026-12-13;
  a 429 aborts the run.
- Mint blocks (for `heldDays`) derive from chain: binary search on
  `ownerOf` existence against archive calls + `eth_getLogs` mint-Transfer
  sweep in 100-block spans where the RPC allows it (binary-search fallback
  where it refuses). Results cache in `tools/mint-blocks.json`; the 30
  reserve mints all landed 2026-11-30 starting block 64416037.

Snapshot cadence is manual: owner/heldDays/badges go stale between runs.
New mints appear on the next regeneration; a newly minted ape not in the
Valid8 map simply has no badge. Closet/background/equipped state has no
writer yet — those fields are the empty starting record.
