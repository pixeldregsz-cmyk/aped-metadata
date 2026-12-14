#!/usr/bin/env node
// ApEd living metadata layer — generator (piece 1, pixel's order 2026-12-13).
//
// Builds living/<tokenId> JSON for all 444 Gen-0 apes from REAL data only:
//   - published metadata files in this repo (metadata/<id>: name, traits, image)
//   - tools/rarity-444.json   (locked rarity table, 2026-11-17)
//   - tools/valid8-founding.json (Valid8 Founding Agent badges, read 2026-12-13)
//   - live Base chain reads (eth_call / eth_getLogs) against the v3 contract
//     0x8baf3fe97cbffa5c4055b77a71de4194c55a8121 via https://base.drpc.org
//
// Design law (BUILD-BOOK, closet/growth): canonical art never changes;
// current look is a separate record layered on top; growth is looks-only.
// Gen-0 apes are Adult; Cub/Juvenile/Adult stages apply to Gen-1.
//
// This is a STATIC SNAPSHOT. Regenerate to refresh owner / heldDays / badges.
// No transactions, no signatures, no spending — read-only RPC only.
// dRPC free-tier limits respected: JSON-RPC batches capped at 3,
// eth_getLogs spans capped at 100 blocks. A 429 aborts the run.
//
// Usage: node tools/generate-living.mjs
//   APED_RPC=<url> overrides the RPC endpoint (any Base archive RPC works;
//   e.g. https://base-rpc.publicnode.com). Requests are paced
//   (APED_RPC_PACE_MS, default 350) to stay under free-tier rate limits —
//   an unpaced run drew a dRPC 429 on 2026-12-13.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONTRACT = "0x8baf3fe97cbffa5c4055b77a71de4194c55a8121";
const RPC = process.env.APED_RPC || "https://base.drpc.org";
const MAX_SUPPLY = 444;
const SOURCE =
  "static snapshot generated from chain reads + published files; regenerate to refresh";

// ---------- keccak-256 (pure JS, verified against ownerOf/Transfer) ----------
const RC = [0x0000000000000001n,0x0000000000008082n,0x800000000000808an,0x8000000080008000n,0x000000000000808bn,0x0000000080000001n,0x8000000080008081n,0x8000000000008009n,0x000000000000008an,0x0000000000000088n,0x0000000080008009n,0x000000008000000an,0x000000008000808bn,0x800000000000008bn,0x8000000000008089n,0x8000000000008003n,0x8000000000008002n,0x8000000000000080n,0x000000000000800an,0x800000008000000an,0x8000000080008081n,0x8000000000008080n,0x0000000080000001n,0x8000000080008008n];
const RHO = [[0,36,3,41,18],[1,44,10,45,2],[62,6,43,15,61],[28,55,25,21,56],[27,20,39,8,14]];
const M64 = (1n << 64n) - 1n;
const rot = (x, n) => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & M64);
function keccak256(bytes) {
  const rate = 136;
  const s = new Array(25).fill(0n);
  const padded = [...bytes, 0x01];
  while (padded.length % rate !== rate - 1) padded.push(0);
  padded.push(0x80);
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate; i++)
      s[(i / 8) | 0] ^= BigInt(padded[off + i]) << BigInt(8 * (i % 8));
    for (let round = 0; round < 24; round++) {
      const C = [], D = [];
      for (let x = 0; x < 5; x++) C[x] = s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20];
      for (let x = 0; x < 5; x++) D[x] = C[(x + 4) % 5] ^ rot(C[(x + 1) % 5], 1);
      for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) s[x + 5 * y] ^= D[x];
      const B = new Array(25).fill(0n);
      for (let x = 0; x < 5; x++)
        for (let y = 0; y < 5; y++) B[y + 5 * ((2 * x + 3 * y) % 5)] = rot(s[x + 5 * y], RHO[x][y]);
      for (let x = 0; x < 5; x++)
        for (let y = 0; y < 5; y++)
          s[x + 5 * y] = B[x + 5 * y] ^ ((~B[((x + 1) % 5) + 5 * y]) & B[((x + 2) % 5) + 5 * y]) & M64;
      s[0] ^= RC[round];
    }
  }
  const out = [];
  for (let i = 0; i < 32; i++) out.push(Number((s[(i / 8) | 0] >> BigInt(8 * (i % 8))) & 0xffn));
  return Buffer.from(out).toString("hex");
}
const selector = (sig) => keccak256([...Buffer.from(sig)]).slice(0, 8);
const SEL = {
  ownerOf: selector("ownerOf(uint256)"),
  totalMinted: selector("totalMinted()"),
  agentIdOf: selector("agentIdOf(uint256)"),
  tokenAccount: selector("tokenAccount(uint256)"),
};
const TRANSFER_TOPIC = "0x" + keccak256([...Buffer.from("Transfer(address,address,uint256)")]);
if (SEL.ownerOf !== "6352211e") throw new Error("keccak self-check failed");

// ---------- RPC (batches of <=3, sequential; 429 = hard stop) ----------
let rpcCalls = 0;
const PACE_MS = Number(process.env.APED_RPC_PACE_MS || 350);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function rpcBatch(requests) {
  if (rpcCalls > 0 && PACE_MS > 0) await sleep(PACE_MS);
  rpcCalls += requests.length;
  const res = await fetch(RPC, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://pixeldregsz-cmyk.github.io",
      "User-Agent": "Mozilla/5.0",
    },
    body: JSON.stringify(requests.map((r, i) => ({ jsonrpc: "2.0", id: i, ...r }))),
  });
  if (res.status === 429) throw new Error("RPC 429 rate limit — aborting, do not retry");
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
  const json = await res.json();
  const arr = Array.isArray(json) ? json : [json];
  arr.sort((a, b) => a.id - b.id);
  return arr;
}
const rpc = async (method, params) => (await rpcBatch([{ method, params }]))[0];
const ethCall = (data, block = "latest") => ({
  method: "eth_call",
  params: [{ to: CONTRACT, data }, block],
});
const word = (n) => n.toString(16).padStart(64, "0");
const hexBlock = (n) => "0x" + n.toString(16);

// Run eth_calls against the ape contract via Multicall3 aggregate3
// (0xcA11bde05977b3631167028862bE2a173976CA11, Base preinstall), 100 reads
// per JSON-RPC request. Plain batch-of-3 probing drew free-tier 429s
// (dRPC and PublicNode, 2026-12-13); multicall keeps a full regeneration
// to a few dozen requests. Returns [{result}|{error}] like raw eth_call.
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const AGGREGATE3 = selector("aggregate3((address,bool,bytes)[])");
function encodeAggregate3(datas) {
  const tuples = datas.map((d) => {
    const bytes = d.replace(/^0x/, "");
    const padded = bytes.padEnd(Math.ceil(bytes.length / 64) * 64, "0");
    return (
      CONTRACT.slice(2).padStart(64, "0") + // target
      word(1) + // allowFailure
      word(0x60) + // bytes offset within tuple
      word(bytes.length / 2) +
      padded
    );
  });
  let offsets = "", offset = tuples.length * 32;
  for (const t of tuples) { offsets += word(offset); offset += t.length / 2; }
  return "0x" + AGGREGATE3 + word(0x20) + word(tuples.length) + offsets + tuples.join("");
}
function decodeAggregate3(hex) {
  const h = hex.replace(/^0x/, "");
  const wordAt = (byteOff) => h.slice(byteOff * 2, byteOff * 2 + 64);
  const uintAt = (byteOff) => parseInt(wordAt(byteOff), 16);
  const arrayStart = uintAt(0);
  const len = uintAt(arrayStart);
  const out = [];
  for (let i = 0; i < len; i++) {
    const tupleStart = arrayStart + 32 + uintAt(arrayStart + 32 + i * 32);
    const success = uintAt(tupleStart) !== 0;
    const bytesStart = tupleStart + uintAt(tupleStart + 32);
    const bytesLen = uintAt(bytesStart);
    const data = "0x" + h.slice((bytesStart + 32) * 2, (bytesStart + 32 + bytesLen) * 2);
    out.push(success ? { result: data } : { error: { message: "execution reverted" } });
  }
  return out;
}
async function callMany(datas, block = "latest") {
  const out = [];
  for (let i = 0; i < datas.length; i += 100) {
    const chunk = datas.slice(i, i + 100);
    const r = await rpc("eth_call", [
      { to: MULTICALL3, data: encodeAggregate3(chunk) },
      block,
    ]);
    if (r.error) throw new Error("multicall eth_call error: " + JSON.stringify(r.error));
    out.push(...decodeAggregate3(r.result));
  }
  return out;
}
const asUint = (r) => (r && r.result && r.result.length > 2 ? parseInt(r.result, 16) : null);
const asAddress = (r) =>
  r && r.result && r.result.length === 66 ? "0x" + r.result.slice(-40).toLowerCase() : null;

// ---------- mint-block derivation ----------
// ownerOf existence is monotonic (no burn path), so a token's mint block is
// binary-searchable against archive eth_calls. Anchor on one uncached token,
// then sweep eth_getLogs mint Transfers (from 0x0) in 100-block spans around
// the anchor until every uncached token is found; fall back to per-token
// binary search for anything the sweep misses. Results cache in
// tools/mint-blocks.json so regeneration stays cheap.
async function existsAt(tokenId, block) {
  const r = await rpc("eth_call", [
    { to: CONTRACT, data: "0x" + SEL.ownerOf + word(tokenId) },
    hexBlock(block),
  ]);
  return !!(r.result && r.result.length > 2);
}
async function mintBlockBySearch(tokenId, currentBlock, loHint = null) {
  let lo = 1, hi = currentBlock; // lo: not minted, hi: minted
  if (loHint && loHint < currentBlock && !(await existsAt(tokenId, loHint))) {
    // Mint is after the latest cached mint block: bracket exponentially
    // (reserve mints land ~24 blocks apart) instead of searching all history.
    lo = loHint;
    let step = 100;
    while (lo + step < currentBlock && !(await existsAt(tokenId, lo + step))) {
      lo += step;
      step *= 2;
    }
    hi = Math.min(lo + step, currentBlock);
  } else if (await existsAt(tokenId, lo)) return lo;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (await existsAt(tokenId, mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}
const maxCachedBlock = (cache) =>
  Math.max(0, ...Object.values(cache).map((e) => e.block || 0)) || null;
async function deriveMintBlocks(tokenIds, cache, currentBlock) {
  const missing = tokenIds.filter((id) => !cache[id]);
  if (!missing.length) return cache;
  const anchor = missing[0];
  const anchorBlock = await mintBlockBySearch(anchor, currentBlock, maxCachedBlock(cache));
  cache[anchor] = { block: anchorBlock };
  const zeroTopic = "0x" + "0".repeat(64);
  const wanted = new Set(missing);
  // Sweep outward from the anchor in 100-block spans (getLogs cap).
  for (let span = 0; span < 200 && [...wanted].some((id) => !cache[id]); span++) {
    const ranges =
      span === 0
        ? [[anchorBlock, anchorBlock + 99]]
        : [
            [anchorBlock + span * 100, anchorBlock + span * 100 + 99],
            [anchorBlock - span * 100, anchorBlock - span * 100 + 99],
          ];
    for (const [from, to] of ranges) {
      if (from < 0 || from > currentBlock) continue;
      const r = await rpc("eth_getLogs", [
        {
          address: CONTRACT,
          topics: [TRANSFER_TOPIC, zeroTopic],
          fromBlock: hexBlock(from),
          toBlock: hexBlock(Math.min(to, currentBlock)),
        },
      ]);
      if (r.error) {
        // Some free RPCs refuse eth_getLogs; fall back to binary search.
        console.log("eth_getLogs refused (" + JSON.stringify(r.error) + "); binary-search fallback");
        span = 200;
        break;
      }
      for (const log of r.result) {
        const id = parseInt(log.topics[3], 16);
        if (wanted.has(id)) cache[id] = { block: parseInt(log.blockNumber, 16) };
      }
    }
  }
  for (const id of missing)
    if (!cache[id])
      cache[id] = { block: await mintBlockBySearch(id, currentBlock, maxCachedBlock(cache)) };
  // Fill timestamps for any entry missing one (3 per batch).
  const needTs = tokenIds.filter((id) => cache[id] && !cache[id].timestamp);
  for (let i = 0; i < needTs.length; i += 3) {
    const chunk = needTs.slice(i, i + 3);
    const res = await rpcBatch(
      chunk.map((id) => ({
        method: "eth_getBlockByNumber",
        params: [hexBlock(cache[id].block), false],
      }))
    );
    chunk.forEach((id, j) => {
      cache[id].timestamp = new Date(parseInt(res[j].result.timestamp, 16) * 1000).toISOString();
    });
  }
  return cache;
}

// ---------- main ----------
async function main() {
  const snapshotAt = new Date().toISOString();
  const rarity = JSON.parse(readFileSync(join(ROOT, "tools/rarity-444.json"), "utf8")).tokens;
  const valid8 = JSON.parse(readFileSync(join(ROOT, "tools/valid8-founding.json"), "utf8"));
  const cachePath = join(ROOT, "tools/mint-blocks.json");
  const mintCache = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, "utf8")) : {};

  const metadata = {};
  for (let id = 1; id <= MAX_SUPPLY; id++)
    metadata[id] = JSON.parse(readFileSync(join(ROOT, "metadata", String(id)), "utf8"));

  const currentBlock = parseInt((await rpc("eth_blockNumber", [])).result, 16);
  const totalMinted = asUint(await rpc("eth_call", [{ to: CONTRACT, data: "0x" + SEL.totalMinted }, "latest"]));
  console.log(`block ${currentBlock} totalMinted ${totalMinted}`);

  // Discover minted set from chain: ownerOf reverts for unminted ids.
  const ids = Array.from({ length: MAX_SUPPLY }, (_, i) => i + 1);
  const ownerRes = await callMany(ids.map((id) => "0x" + SEL.ownerOf + word(id)));
  const owners = {};
  ids.forEach((id, i) => {
    const o = asAddress(ownerRes[i]);
    if (o && o !== "0x" + "0".repeat(40)) owners[id] = o;
  });
  const mintedIds = Object.keys(owners).map(Number).sort((a, b) => a - b);
  console.log(`minted discovered: ${mintedIds.length} [${mintedIds.join(",")}]`);
  if (mintedIds.length !== totalMinted)
    throw new Error(`minted count ${mintedIds.length} != totalMinted ${totalMinted} — refusing to write`);

  const agentRes = await callMany(mintedIds.map((id) => "0x" + SEL.agentIdOf + word(id)));
  const walletRes = await callMany(mintedIds.map((id) => "0x" + SEL.tokenAccount + word(id)));
  const agentIds = {}, wallets = {};
  mintedIds.forEach((id, i) => {
    agentIds[id] = asUint(agentRes[i]) || null;
    wallets[id] = asAddress(walletRes[i]);
  });

  await deriveMintBlocks(mintedIds, mintCache, currentBlock);
  writeFileSync(cachePath, JSON.stringify(mintCache, null, 1) + "\n");

  mkdirSync(join(ROOT, "living"), { recursive: true });
  for (const id of ids) {
    const md = metadata[id];
    const callsign = md.name.includes("— ") ? md.name.split("— ").slice(1).join("— ") : md.name;
    const rar = rarity[String(id)];
    if (!rar || rar.callsign !== callsign)
      throw new Error(`rarity/callsign mismatch for #${id}: ${JSON.stringify(rar)} vs ${callsign}`);
    const minted = id in owners;
    const mint = minted ? mintCache[id] : null;
    const heldDays = mint
      ? Math.floor((Date.parse(snapshotAt) - Date.parse(mint.timestamp)) / 86400000)
      : null;
    const badge = minted && valid8.tokens[String(id)] ? valid8.tokens[String(id)] : null;
    const badges = badge
      ? [
          {
            kind: "valid8-founding-agent",
            agentId: badge.valid8AgentId,
            score: badge.score,
            badgeUrl: `https://quicksilveralgo.com/valid8/badges/${badge.valid8AgentId}`,
          },
        ]
      : [];
    const events = [];
    if (minted)
      events.push({
        kind: "minted",
        detail: `Minted on Base in block ${mint.block} (${mint.timestamp}); held ${heldDays} days at snapshot.`,
      });
    if (badge)
      events.push({
        kind: "founding-agent",
        detail: `Valid8 Founding Agent ${badge.valid8AgentId}, score ${badge.score} (read ${valid8.scoreReadDate}); badge https://quicksilveralgo.com/valid8/badges/${badge.valid8AgentId}.`,
      });
    const record = {
      tokenId: id,
      name: callsign,
      generation: 0,
      minted,
      owner: minted ? owners[id] : null,
      stage: "Adult",
      heldDays,
      rarity: { tier: rar.tier, score: rar.score },
      traits: md.attributes.map((a) => ({ trait_type: a.trait_type, value: a.value })),
      canonicalImage: md.image,
      currentLook: { image: md.image, background: null, equipped: [] },
      closet: { owned: [], equipped: [] },
      wallet: minted ? wallets[id] : null,
      agentId: minted ? agentIds[id] : null,
      endpoint: minted ? `https://aped-agent-runtime.netlify.app/mcp/${id}` : null,
      context: `https://pixeldregsz-cmyk.github.io/aped-metadata/context/${id}`,
      badges,
      events,
      snapshotAt,
      source: SOURCE,
    };
    writeFileSync(join(ROOT, "living", String(id)), JSON.stringify(record, null, 2) + "\n");
  }
  console.log(`wrote living/1..${MAX_SUPPLY} (${mintedIds.length} minted) snapshotAt=${snapshotAt} rpcCalls=${rpcCalls}`);
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
