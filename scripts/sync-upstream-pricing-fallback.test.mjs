import assert from "node:assert/strict";
import test from "node:test";

import { parseUpstreamPricing } from "./sync-upstream-pricing-fallback.mjs";

const table = (body) => `
import { x } from "y";

const MODEL_PRICING: Record<
  string,
  { input: number; output: number; cacheRead: number; cacheWrite: number }
> = {
${body}
};

function resolvePricing() {}
`;

test("parses bare, provider-qualified and commented rows", () => {
  const rows = parseUpstreamPricing(table(`
  // -- Anthropic --
  "claude-opus-5":    { input: 5,    output: 25,   cacheRead: 0.50, cacheWrite: 6.25 },
  "cursor/auto":      { input: 1.25, output: 6,    cacheRead: 0.25, cacheWrite: 0 },

  // Legacy fallback bucket.
  "cursor":           { input: 3,    output: 15,   cacheRead: 0.5,  cacheWrite: 0 },
`));
  assert.deepEqual(rows, {
    "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    "cursor/auto": { input: 1.25, output: 6, cacheRead: 0.25, cacheWrite: 0 },
    cursor: { input: 3, output: 15, cacheRead: 0.5, cacheWrite: 0 },
  });
});

test("fails when the MODEL_PRICING table is missing", () => {
  assert.throws(() => parseUpstreamPricing("const OTHER = {};"), /MODEL_PRICING/);
});

test("fails on a row it cannot parse instead of dropping it", () => {
  assert.throws(
    () => parseUpstreamPricing(table(`  "o3": { input: 2, output: 8, cacheRead: RATE },`)),
    /"o3"/,
  );
});

test("fails on a duplicate key", () => {
  const row = `  "o3": { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 2 },\n`;
  assert.throws(() => parseUpstreamPricing(table(row + row)), /duplicate.*"o3"/);
});
