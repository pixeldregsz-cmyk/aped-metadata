#!/usr/bin/env node
// Tests for the living metadata layer. Usage: node tools/test-living.mjs [--skip-idempotence]
// Asserts known chain facts (#6, #367), totalMinted, 444 files, 30 minted
// with Valid8 badges, an unminted example (#100), and regeneration
// idempotence (second run diffs empty except snapshotAt).
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0, fail = 0;
const check = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
const load = (id) => JSON.parse(readFileSync(join(ROOT, "living", String(id)), "utf8"));

const files = readdirSync(join(ROOT, "living")).filter((f) => /^\d+$/.test(f));
check("444 living files", files.length === 444, `got ${files.length}`);
const all = files.map((f) => load(Number(f))).sort((a, b) => a.tokenId - b.tokenId);
check("tokenIds 1..444", all.every((r, i) => r.tokenId === i + 1));

const FIELDS = ["tokenId","name","generation","minted","owner","stage","heldDays","rarity","traits","canonicalImage","currentLook","closet","wallet","agentId","endpoint","context","badges","events","snapshotAt","source"];
check("exact field set+order on all", all.every((r) => JSON.stringify(Object.keys(r)) === JSON.stringify(FIELDS)));
check("generation 0 / stage Adult on all", all.every((r) => r.generation === 0 && r.stage === "Adult"));
check("currentLook starts at canonical art, empty closet",
  all.every((r) => r.currentLook.image === r.canonicalImage && r.currentLook.background === null &&
    r.currentLook.equipped.length === 0 && r.closet.owned.length === 0 && r.closet.equipped.length === 0));
check("context URL shape", all.every((r) => r.context === `https://pixeldregsz-cmyk.github.io/aped-metadata/context/${r.tokenId}`));

const minted = all.filter((r) => r.minted);
check("30 minted in files", minted.length === 30, `got ${minted.length}`);
check("minted ids match known reserve set",
  JSON.stringify(minted.map((r) => r.tokenId)) ===
    JSON.stringify([6,13,23,32,46,47,49,51,89,92,117,126,141,150,157,169,206,219,226,231,267,276,308,321,335,367,385,388,428,435]));
check("all minted have owner/wallet/agentId/endpoint/heldDays",
  minted.every((r) => /^0x[0-9a-f]{40}$/.test(r.owner) && /^0x[0-9a-f]{40}$/.test(r.wallet) &&
    Number.isInteger(r.agentId) && r.endpoint === `https://aped-agent-runtime.netlify.app/mcp/${r.tokenId}` &&
    Number.isInteger(r.heldDays) && r.heldDays >= 0));
check("30 minted each carry exactly one Valid8 badge",
  minted.every((r) => r.badges.length === 1 && r.badges[0].kind === "valid8-founding-agent"));
const badgeIds = minted.map((r) => r.badges[0].agentId).sort((a, b) => a - b);
check("badge ids are 1231977..1232006 unique",
  JSON.stringify(badgeIds) === JSON.stringify(Array.from({ length: 30 }, (_, i) => 1231977 + i)));
check("badge urls match ids",
  minted.every((r) => r.badges[0].badgeUrl === `https://quicksilveralgo.com/valid8/badges/${r.badges[0].agentId}`));
check("events: minted+founding on minted, none on unminted",
  minted.every((r) => r.events.map((e) => e.kind).join(",") === "minted,founding-agent") &&
    all.filter((r) => !r.minted).every((r) => r.events.length === 0 && r.badges.length === 0));

const r6 = load(6);
check("#6 IRON LUNG", r6.name === "IRON LUNG" && r6.minted === true);
check("#6 owner", r6.owner === "0x4f9883c7331ba59a56360ffa3c332e0bc09029fc", r6.owner);
check("#6 wallet", r6.wallet === "0xe3b0fcaf05b4dd7379852849d7193eacb26dfaa9", r6.wallet);
check("#6 chain agentId 1232016", r6.agentId === 1232016, String(r6.agentId));
check("#6 badge 1231977 score 88", r6.badges[0].agentId === 1231977 && r6.badges[0].score === 88);
check("#6 rarity Mythic 2821.8", r6.rarity.tier === "Mythic" && r6.rarity.score === 2821.8);
check("#6 mint event block 64416037 / 2026-11-30",
  r6.events[0].detail.includes("block 64416037") && r6.events[0].detail.includes("2026-11-30T21:19:43"), r6.events[0].detail);
check("#6 heldDays consistent with mint timestamp",
  r6.heldDays === Math.floor((Date.parse(r6.snapshotAt) - Date.parse("2026-11-30T21:19:43.000Z")) / 86400000),
  String(r6.heldDays));

const r367 = load(367);
check("#367 CEDAR", r367.name === "CEDAR" && r367.minted === true);
check("#367 owner", r367.owner === "0xa741dad09fff5de643283142ed339b9f0b52b146", r367.owner);
check("#367 chain agentId 1232041", r367.agentId === 1232041, String(r367.agentId));
check("#367 badge 1232002 score 85", r367.badges[0].agentId === 1232002 && r367.badges[0].score === 85);

const r100 = load(100);
check("#100 unminted shape",
  r100.minted === false && r100.owner === null && r100.wallet === null && r100.agentId === null &&
    r100.endpoint === null && r100.heldDays === null && r100.badges.length === 0 && r100.events.length === 0);

// Traits/canonical image agree with published metadata; rarity tier counts locked.
let traitsOk = true;
for (const r of all) {
  const md = JSON.parse(readFileSync(join(ROOT, "metadata", String(r.tokenId)), "utf8"));
  if (r.canonicalImage !== md.image || JSON.stringify(r.traits) !== JSON.stringify(md.attributes)) traitsOk = false;
}
check("traits+canonicalImage match published metadata for all 444", traitsOk);
const tierCounts = {};
for (const r of all) tierCounts[r.rarity.tier] = (tierCounts[r.rarity.tier] || 0) + 1;
check("rarity tier counts locked 7/13/33/80/133/178",
  tierCounts.Mythic === 7 && tierCounts.Legendary === 13 && tierCounts.Epic === 33 &&
    tierCounts.Rare === 80 && tierCounts.Uncommon === 133 && tierCounts.Common === 178 &&
    Object.keys(tierCounts).length === 6,
  JSON.stringify(tierCounts));

// Live totalMinted cross-check.
const res = await fetch(process.env.APED_RPC || "https://base.drpc.org", {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: "https://pixeldregsz-cmyk.github.io", "User-Agent": "Mozilla/5.0" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call",
    params: [{ to: "0x8baf3fe97cbffa5c4055b77a71de4194c55a8121", data: "0xa2309ff8" }, "latest"] }),
});
if (res.status === 429) { console.log("FAIL live totalMinted: RPC 429"); fail++; }
else {
  const j = await res.json();
  check("live totalMinted() == 30 == minted in files", parseInt(j.result, 16) === 30 && minted.length === 30, j.result);
}

if (!process.argv.includes("--skip-idempotence")) {
  const strip = (s) => s.replace(/"snapshotAt": "[^"]+"/, '"snapshotAt": "X"');
  const before = files.map((f) => strip(readFileSync(join(ROOT, "living", f), "utf8")));
  execFileSync("node", [join(ROOT, "tools/generate-living.mjs")], { stdio: "inherit" });
  const after = files.map((f) => strip(readFileSync(join(ROOT, "living", f), "utf8")));
  const diffs = files.filter((f, i) => before[i] !== after[i]);
  check("regeneration idempotent except snapshotAt", diffs.length === 0, `diffs: ${diffs.join(",")}`);
} else console.log("SKIP idempotence (--skip-idempotence)");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
