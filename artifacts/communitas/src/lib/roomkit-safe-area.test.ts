// Regression test for the iOS Dynamic Island clipping fix on the 100ms
// streaming sub-pages (Chat / Participants / Virtual Background / Polls
// list / Polls create / Room Details).
//
// REPLACES: the old `e2e/streaming-sub-pages.spec.ts` + DOM-scanner
// fixture, which validated a runtime heuristic that silently regressed
// on TestFlight builds #89, #90, and #91. The fix now lives at the SDK
// source (see `patches/@100mslive__roomkit-react@0.4.2.patch` and the
// "100ms iOS notch fix is a pnpm patch" architecture-decision in
// `replit.md`), so the meaningful regression check is "is the patch
// actually applied to the resolved SDK bundle".
//
// This test reads the resolved @100mslive/roomkit-react dist files and
// asserts that ALL THREE safe-area-inset-top edits are present:
//   1. Wrapper3 (SidePane mobile wrapper) at @lg AND @md breakpoints —
//      uses `calc($N + env(safe-area-inset-top))`
//   2. Container3 (Polls create-poll absolute-positioned inner pane) —
//      uses `env(safe-area-inset-top)`
//   3. Virtual Background SidePaneComponent inline `css` override —
//      Stitches inline css emits AFTER base styles, so the per-pane
//      `padding` shorthand on Wrapper3 wipes out edit #1 unless the
//      VB override re-declares its own safe-area paddingTop after the
//      shorthand. (TestFlight #92 shipped #1+#2 but VB still clipped.)
//
// If a future SDK bump or `pnpm install` ever drops the patch, this
// test fails before the bad bundle can ship to TestFlight.
//
// Run with:
//   pnpm --filter @workspace/communitas run test

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PKG_LINK = resolve(
  __dirname,
  "../../node_modules/@100mslive/roomkit-react",
);

function loadDist(file: "index.js" | "index.cjs.js"): string {
  const real = realpathSync(PKG_LINK);
  return readFileSync(`${real}/dist/${file}`, "utf8");
}

// Three distinct edits. All required.
//
// Wrapper3 has two breakpoints: @lg uses `calc($10 + env(...))` and @md
// uses `calc($6 + env(...))`. The VB override also uses `calc($10 + env(...))`,
// so a generic `calc($N + env(...))` count would be satisfied by VB alone +
// one Wrapper line — and could miss losing a Wrapper breakpoint. Match the
// two Wrapper breakpoints by their distinct token literals instead.
const WRAPPER3_LG_PATTERN = /paddingTop: "calc\(\$10 \+ env\(safe-area-inset-top\)\)"/g; // @lg + VB both match
const WRAPPER3_MD_PATTERN = /paddingTop: "calc\(\$6 \+ env\(safe-area-inset-top\)\)"/;   // @md only — unique
const CONTAINER3_PATTERN = /paddingTop: "env\(safe-area-inset-top\)"/g;
// VB override: the inline css literal on the VB SidePaneComponent must
// declare paddingTop AFTER the `p:` shorthand so Stitches emits
// `padding-top: calc(...)` later in the cascade than `padding: ...`.
const VB_OVERRIDE_PATTERN = /css: \{ p: "\$10 \$6 \$10 \$10", paddingTop: "calc\(\$10 \+ env\(safe-area-inset-top\)\)" \}/;

for (const distFile of ["index.js", "index.cjs.js"] as const) {
  test(`roomkit-react ${distFile} has Wrapper3 + Container3 + VB safe-area patch`, () => {
    const src = loadDist(distFile);

    // @md uses $6 (unique to Wrapper3 @md). If this is missing, the Wrapper3
    // @md breakpoint edit is gone — VB also uses $10 so a $10 count alone
    // could not detect a missing Wrapper breakpoint.
    assert.ok(
      WRAPPER3_MD_PATTERN.test(src),
      `Expected Wrapper3 @md paddingTop "calc($6 + env(safe-area-inset-top))" ` +
        `in dist/${distFile}. The pnpm patch on @100mslive/roomkit-react is missing ` +
        `the Wrapper3 @md breakpoint edit. See replit.md → "100ms iOS notch fix is a pnpm patch".`,
    );

    // $10 + env(...) appears in BOTH Wrapper3 @lg AND the VB override (two
    // distinct sites). Require >=2 to ensure neither has been dropped.
    const lgMatches = src.match(WRAPPER3_LG_PATTERN) ?? [];
    assert.ok(
      lgMatches.length >= 2,
      `Expected >=2 occurrences of paddingTop "calc($10 + env(safe-area-inset-top))" ` +
        `in dist/${distFile} (Wrapper3 @lg + VB override), found ${lgMatches.length}. ` +
        `The pnpm patch on @100mslive/roomkit-react is missing one of the $10-tier edits. ` +
        `See replit.md → "100ms iOS notch fix is a pnpm patch".`,
    );

    const containerMatches = src.match(CONTAINER3_PATTERN) ?? [];
    assert.ok(
      containerMatches.length >= 1,
      `Expected >=1 Container3 env(safe-area-inset-top) paddingTop hit in dist/${distFile}, ` +
        `found ${containerMatches.length}. The pnpm patch on @100mslive/roomkit-react ` +
        `is missing the Polls-create flow edit. See replit.md → "100ms iOS notch fix ` +
        `is a pnpm patch".`,
    );

    assert.ok(
      VB_OVERRIDE_PATTERN.test(src),
      `Expected the Virtual Background SidePaneComponent inline css override ` +
        `in dist/${distFile} to declare paddingTop AFTER the 'p' shorthand ` +
        `(\`{ p: "$10 $6 $10 $10", paddingTop: "calc($10 + env(safe-area-inset-top))" }\`). ` +
        `Without this third edit, the VB sub-page's padding shorthand wipes out ` +
        `Wrapper3's base safe-area paddingTop and the header clips the iPhone ` +
        `Dynamic Island. See replit.md → "100ms iOS notch fix is a pnpm patch".`,
    );
  });
}
