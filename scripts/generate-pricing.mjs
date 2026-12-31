#!/usr/bin/env node
// Fetch https://models.dev/api.json (the open-source pricing database
// OpenCode uses internally, MIT-licensed), filter it to the LLM
// providers Multica runtimes actually emit, and write a static pricing
// snapshot to packages/views/runtimes/pricing.generated.ts.
//
// Output is keyed by both `<provider>/<model>` (OpenCode form) and
// bare `<model>` (Claude-direct / legacy daemon form). Only the `cost`
// field of each model entry is preserved.
//
// Usage:
//   node scripts/generate-pricing.mjs                # live fetch
//   MODELS_DEV_PATH=/path/to/api.json node scripts/generate-pricing.mjs
//
// Keys models.dev lacks are filled from upstream's hand-maintained table
// (scripts/upstream-pricing-fallback.json); after rebasing onto a new
// upstream base, refresh it first with
//   node scripts/sync-upstream-pricing-fallback.mjs <upstream-ref>
//
// Re-run whenever upstream prices change. The output file is checked in
// so production builds don't depend on `models.dev` being reachable.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const OUTPUT_PATH = resolve(
  REPO_ROOT,
  "packages/views/runtimes/pricing.generated.ts",
);
const FALLBACK_PATH = resolve(__dirname, "upstream-pricing-fallback.json");

// LLM providers (as keyed in models.dev) whose models Multica runtimes
// surface in usage data. Add a provider here only if a Multica runtime
// can actually emit a `<provider>/<model>` pair under it — extra
// providers just bloat the snapshot with markup-laden re-hosts (see
// 302ai, helicone, etc., which we deliberately leave out).
const ALLOWED_PROVIDERS = [
  // First-party providers — bare keys win when there is a collision.
  "anthropic",
  "deepseek",
  "google",
  "moonshotai",
  "openai",
  "xai",
  "zai",
  // Aggregators — prefixed keys only; bare keys are skipped if already
  // claimed by a first-party provider above.
  "github-copilot",
  "opencode",
  "opencode-go",
];

async function loadModelsDev() {
  const path = process.env.MODELS_DEV_PATH;
  if (path) return JSON.parse(readFileSync(path, "utf8"));
  const res = await fetch("https://models.dev/api.json");
  if (!res.ok) throw new Error(`models.dev fetch ${res.status}`);
  return await res.json();
}

(async () => {
  const db = await loadModelsDev();

  const skippedProviders = ALLOWED_PROVIDERS.filter((p) => !db[p]);
  if (skippedProviders.length) {
    console.warn(
      "Warning: allowed providers missing from models.dev: " +
        skippedProviders.join(", "),
    );
  }

  const rows = new Map(); // deduplicate by key
  let pricedCount = 0;
  let skippedNoCost = 0;

  // Manual overrides, applied before models.dev: a few models.dev rows
  // disagree with the rates Multica's tests and dashboards are pinned to, or
  // are missing entirely; seed them here so the generated snapshot stays
  // consistent with the maintained catalog. Runtime-routed keys (`cursor/*`,
  // `antigravity/*`, `kimi/*`) come from the upstream fallback below.
  const extraEntries = [
    // OpenAI Codex CLI default; models.dev currently prices this lower than
    // the published $1.25 / $10 tier the dashboard tests are pinned to.
    { key: "gpt-5-codex",           input: 1.25, output: 10,   cache_read: 0.125, cache_write: 1.25 },
    // z.ai ships *-flash family members at $0; models.dev omits these entries.
    { key: "glm-4.5-flash",         input: 0,    output: 0,    cache_read: 0,     cache_write: 0 },
    { key: "glm-4.7-flash",         input: 0,    output: 0,    cache_read: 0,     cache_write: 0 },
    // DeepSeek's docs route the legacy deepseek-chat / deepseek-reasoner
    // aliases to the current deepseek-v4-flash tier; models.dev no longer
    // lists either alias at all, so seed them here at the same rate.
    { key: "deepseek-chat",         input: 0.14, output: 0.28, cache_read: 0.0028, cache_write: 0.14 },
    { key: "deepseek-reasoner",     input: 0.14, output: 0.28, cache_read: 0.0028, cache_write: 0.14 },
    { key: "deepseek/deepseek-chat",     input: 0.14, output: 0.28, cache_read: 0.0028, cache_write: 0.14 },
    { key: "deepseek/deepseek-reasoner", input: 0.14, output: 0.28, cache_read: 0.0028, cache_write: 0.14 },
  ];
  for (const e of extraEntries) {
    if (!rows.has(e.key)) {
      rows.set(e.key, e);
      pricedCount++;
    }
  }

  for (const provider of ALLOWED_PROVIDERS) {
    const prov = db[provider];
    if (!prov) continue;
    const ids = Object.keys(prov.models || {}).sort();
    for (const id of ids) {
      const cost = prov.models[id]?.cost;
      // Skip entries without real per-token pricing — both missing values
      // and explicit zeros. Subscription providers (github-copilot) list
      // their full catalog with cost: {0,0,0,0}; those rows shadow first-
      // party prices once mapped to bare keys (e.g. `claude-opus-4.7`
      // would resolve to $0 instead of Anthropic's $5/$25).
      if (!cost || (!cost.input && !cost.output)) {
        skippedNoCost++;
        continue;
      }
      // Emit both the provider-prefixed key (OpenCode form) and the bare
      // key (legacy daemon form). The resolver is a simple exact match,
      // so both shapes need their own row.
      // First-party providers (anthropic, deepseek, google, moonshotai, openai, xai)
      // win over aggregators (opencode, opencode-go) when a bare key collides.
      const withProvider = `${provider}/${id}`;
      if (!rows.has(withProvider)) {
        rows.set(withProvider, cost);
        pricedCount++;
      }
      if (!rows.has(id)) {
        rows.set(id, cost);
        pricedCount++;
      }
    }
  }

  // Upstream fallback: every key in upstream's hand-maintained table
  // (scripts/upstream-pricing-fallback.json, refreshed by
  // sync-upstream-pricing-fallback.mjs) that neither the overrides nor
  // models.dev produced. These rows only fill gaps — never override a rate —
  // so the snapshot always prices at least what upstream prices.
  const fallback = JSON.parse(readFileSync(FALLBACK_PATH, "utf8"));
  let fallbackCount = 0;
  for (const [key, r] of Object.entries(fallback.rows)) {
    if (rows.has(key)) continue;
    rows.set(key, { ...r, upstream: true });
    pricedCount++;
    fallbackCount++;
  }

  const today = new Date().toISOString().slice(0, 10);
  const lines = [
    "// AUTO-GENERATED — do not edit by hand.",
    "//",
    "// Source: https://models.dev/api.json (MIT, community-maintained,",
    "// the same dataset OpenCode uses internally).",
    `// Snapshot: ${today}`,
    "//",
    "// Regenerate with: node scripts/generate-pricing.mjs",
    "",
    "// Keys are either `<provider>/<model>` (OpenCode form) or bare `<model>`",
    "// (legacy daemon form). The resolver does a simple exact match, so both",
    "// shapes need their own row.",
    "export const MODEL_PRICING: Readonly<Record<string, {",
    "  input: number;",
    "  output: number;",
    "  cacheRead: number;",
    "  cacheWrite: number;",
    "}>> = {",
  ];

  const sortedKeys = [...rows.keys()].sort();

  // Pre-compute clamped effective pricing for all rows so we can do the
  // redundancy check and the final emit in one pass.
  const effective = new Map();
  for (const [key, c] of rows) {
    // Upstream rows are already curated in the resolver's shape; emit them
    // verbatim (e.g. MiniMax bills cache writes below the input rate).
    if (c.upstream) {
      effective.set(key, { input: c.input, output: c.output, cacheRead: c.cacheRead, cacheWrite: c.cacheWrite });
      continue;
    }
    // Clamp cacheRead to input so estimateCacheSavings never goes negative.
    // models.dev has a few upstream-quirky rows (e.g. gpt-3.5-turbo) where
    // cache_read > input, which would make "money saved by the cache" a
    // negative number. A discount can never cost more than the full rate.
    const cacheRead = Math.min(c.cache_read ?? c.input, c.input);
    // Clamp cacheWrite to >= input. Prompt-cache writes are billed at or
    // above the input rate everywhere we've checked, so an upstream row
    // with cacheWrite < input (e.g. claude-3-sonnet-20240229 listing
    // cache_write: 0.3 vs input: 3) is almost certainly a data error and
    // would systematically under-bill cache-creation tokens.
    // Exception: explicit 0 is intentional (Cursor does not bill cache writes).
    const cacheWrite = (c.cache_write === 0) ? 0 : Math.max(c.cache_write ?? c.input, c.input);
    effective.set(key, { input: c.input, output: c.output, cacheRead, cacheWrite });
  }

  const pricingId = (p) =>
    `${p.input}|${p.output}|${p.cacheRead}|${p.cacheWrite}`;

  // Fully-canonical form: mirrors the resolver's canonicalCandidates
  // transformations (utils.ts:280-317) that eliminate resolver-equivalent
  // aliases — strip provider prefix, apply claude dot→dash, strip context
  // tag, strip trailing date. Two keys with the same FC and identical
  // effective pricing resolve to the same entry; keep only the FC
  // representative and drop the redundant alias.
  //
  // Critically, canonAnthropic only applies to claude-* IDs — OpenAI
  // dot/dash (gpt-5.4 ≠ gpt-5-4) are NOT normalized and must both stay.
  //
  // github-copilot/* entries with real pricing land here too: their dashed
  // provider counterpart does not exist in models.dev, but stripProvider
  // reaches the identical bare-model entry (e.g. github-copilot/claude-opus-4.7
  // → claude-opus-4-7 — same $5/$25 rate). Safe to drop: the resolver's
  // stripProvider step finds the bare key without the vendor row.
  const fullyCanonical = (key) => {
    const i = key.indexOf("/");
    let s =
      i > 0 && /^[a-z][a-z0-9_-]*$/i.test(key.slice(0, i))
        ? key.slice(i + 1)
        : key;
    if (s.startsWith("claude-")) s = s.replace(/\./g, "-");
    s = s.replace(/\[[^\]]+\]$/, "");
    s = s.replace(/-(20\d{2}-\d{2}-\d{2}|20\d{6}|latest)$/, "");
    return s;
  };

  let skippedRedundant = 0;

  for (const key of sortedKeys) {
    const fc = fullyCanonical(key);
    if (
      fc !== key &&
      effective.has(fc) &&
      pricingId(effective.get(fc)) === pricingId(effective.get(key))
    ) {
      skippedRedundant++;
      continue;
    }
    const eff = effective.get(key);
    lines.push(`  ${JSON.stringify(key)}: { input: ${eff.input}, output: ${eff.output}, cacheRead: ${eff.cacheRead}, cacheWrite: ${eff.cacheWrite} },`);
  }
  lines.push("};");
  lines.push("");

  mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
  writeFileSync(OUTPUT_PATH, lines.join("\n"));

  console.log(`Wrote ${OUTPUT_PATH}`);
  console.log(`  Providers included: ${ALLOWED_PROVIDERS.length - skippedProviders.length}`);
  console.log(`  Models with pricing: ${pricedCount}`);
  console.log(`  Models skipped (no cost data): ${skippedNoCost}`);
  console.log(`  Upstream fallback rows (${fallback.source.commit.slice(0, 10)}): ${fallbackCount}`);
  console.log(`  Resolver-equivalent duplicates skipped: ${skippedRedundant}`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
