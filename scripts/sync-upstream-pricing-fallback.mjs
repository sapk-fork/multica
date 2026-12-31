#!/usr/bin/env node
// Extract the hand-maintained MODEL_PRICING table from an upstream
// multica-ai/multica revision and write it to
// scripts/upstream-pricing-fallback.json. generate-pricing.mjs emits those
// rows only for keys models.dev does not produce, so the generated snapshot
// covers at least every model upstream prices, while models.dev keeps
// deciding the rate wherever it has a row.
//
// Usage (run after rebasing onto a new upstream base):
//   node scripts/sync-upstream-pricing-fallback.mjs <git-ref>
//   node scripts/generate-pricing.mjs

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const UTILS_PATH = "packages/views/runtimes/utils.ts";
export const FALLBACK_PATH = resolve(__dirname, "upstream-pricing-fallback.json");

const NUM = String.raw`(-?\d+(?:\.\d+)?)`;
const ROW = new RegExp(
  String.raw`^\s*"([^"]+)":\s*\{\s*input:\s*${NUM},\s*output:\s*${NUM},\s*cacheRead:\s*${NUM},\s*cacheWrite:\s*${NUM}\s*\},?\s*(?://.*)?$`,
);

// Parse the `const MODEL_PRICING ... = { ... };` table out of upstream's
// utils.ts source. Throws on any row it can't read rather than silently
// dropping it, so a format change upstream fails the sync loudly.
export function parseUpstreamPricing(source) {
  const start = source.search(/^const MODEL_PRICING\b/m);
  if (start < 0) throw new Error("MODEL_PRICING table not found");
  const open = source.indexOf("> = {", start);
  const close = source.indexOf("\n};", open);
  if (open < 0 || close < 0) throw new Error("MODEL_PRICING table is not closed");

  const rows = {};
  for (const line of source.slice(open + "> = {".length, close).split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//")) continue;
    const m = ROW.exec(line);
    if (!m) throw new Error(`cannot parse MODEL_PRICING row: ${trimmed}`);
    const [, key, input, output, cacheRead, cacheWrite] = m;
    if (key in rows) throw new Error(`duplicate MODEL_PRICING key "${key}"`);
    rows[key] = {
      input: Number(input),
      output: Number(output),
      cacheRead: Number(cacheRead),
      cacheWrite: Number(cacheWrite),
    };
  }
  return rows;
}

function main() {
  const ref = process.argv[2];
  if (!ref) {
    console.error("Usage: node scripts/sync-upstream-pricing-fallback.mjs <git-ref>");
    process.exit(2);
  }
  const git = (...args) => execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
  const commit = git("rev-parse", "--verify", `${ref}^{commit}`).trim();
  const rows = parseUpstreamPricing(git("show", `${commit}:${UTILS_PATH}`));
  const sorted = Object.fromEntries(Object.keys(rows).sort().map((k) => [k, rows[k]]));
  writeFileSync(
    FALLBACK_PATH,
    JSON.stringify({ source: { commit, path: UTILS_PATH }, rows: sorted }, null, 2) + "\n",
  );
  console.log(`Wrote ${Object.keys(sorted).length} rows from ${commit} to ${FALLBACK_PATH}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
