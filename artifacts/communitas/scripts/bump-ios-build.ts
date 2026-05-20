/**
 * One-command iOS build number bump (task #257).
 *
 * Apple requires CFBundleVersion (a.k.a. CURRENT_PROJECT_VERSION) to
 * strictly increase with every TestFlight / App Store upload, even when
 * the marketing version (1.0) and the actual code are unchanged. Forgetting
 * to bump it causes the upload to be rejected as a duplicate of the previous
 * build — a foot-gun we hit often enough that we want a single command to
 * do it atomically.
 *
 * What this script does, in order:
 *   1. Reads CURRENT_PROJECT_VERSION out of
 *      `ios/App/App.xcodeproj/project.pbxproj`. The file declares it twice
 *      — once under the Debug XCBuildConfiguration and once under Release.
 *      We refuse to run if the two values disagree, because that means
 *      a previous bump was half-applied and we'd otherwise paper over it.
 *   2. Increments both occurrences by exactly one and writes the file back.
 *   3. Prepends a new row to the version-history table in
 *      `resources/MOBILE_BUILD.md` with the new build number, today's date
 *      (UTC, YYYY-MM-DD), and a `TODO: describe this build` placeholder
 *      the developer fills in before committing.
 *   4. Prints the next manual step (cap:sync → cap open ios → Archive →
 *      Upload) so a freshly-bumped tree is one keystroke away from being
 *      ready to archive.
 *
 * Run with:
 *   pnpm --filter @workspace/communitas run cap:bump:ios
 *
 * Exits non-zero (and writes nothing) on any sanity-check failure so a
 * partial bump can never sneak into the repo.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ARTIFACT_ROOT = resolve(__dirname, "..");
const PBXPROJ_PATH = resolve(
  ARTIFACT_ROOT,
  "ios/App/App.xcodeproj/project.pbxproj",
);
const MOBILE_BUILD_MD_PATH = resolve(
  ARTIFACT_ROOT,
  "resources/MOBILE_BUILD.md",
);

const PBXPROJ_LINE_RE = /CURRENT_PROJECT_VERSION = (\d+);/g;

function fail(message: string): never {
  console.error(`bump-ios-build: ${message}`);
  process.exit(1);
}

function readCurrentBuildNumber(pbxproj: string): number {
  const matches = [...pbxproj.matchAll(PBXPROJ_LINE_RE)];
  if (matches.length === 0) {
    fail(
      `no CURRENT_PROJECT_VERSION lines found in ${PBXPROJ_PATH}. ` +
        `Has the iOS project structure changed?`,
    );
  }
  if (matches.length !== 2) {
    fail(
      `expected exactly 2 CURRENT_PROJECT_VERSION lines (Debug + Release) ` +
        `in ${PBXPROJ_PATH}, found ${matches.length}. Refusing to bump.`,
    );
  }
  const values = matches.map((m) => Number.parseInt(m[1]!, 10));
  const [debug, release] = values as [number, number];
  if (!Number.isFinite(debug) || !Number.isFinite(release)) {
    fail(`could not parse CURRENT_PROJECT_VERSION values: ${values.join(", ")}`);
  }
  if (debug !== release) {
    fail(
      `Debug and Release CURRENT_PROJECT_VERSION disagree (Debug=${debug}, ` +
        `Release=${release}). Fix the mismatch by hand before running this ` +
        `script — silently picking one side would mask a previous bad bump.`,
    );
  }
  return debug;
}

function bumpPbxproj(pbxproj: string, current: number, next: number): string {
  const expected = `CURRENT_PROJECT_VERSION = ${current};`;
  const replacement = `CURRENT_PROJECT_VERSION = ${next};`;
  const occurrences = pbxproj.split(expected).length - 1;
  if (occurrences !== 2) {
    fail(
      `expected to replace 2 occurrences of "${expected}", but found ` +
        `${occurrences}. Refusing to write a partial bump.`,
    );
  }
  return pbxproj.split(expected).join(replacement);
}

function todayUtcISODate(): string {
  // YYYY-MM-DD in UTC, matching the existing rows in MOBILE_BUILD.md.
  return new Date().toISOString().slice(0, 10);
}

function prependHistoryRow(
  doc: string,
  newBuild: number,
  date: string,
): string {
  // The history table looks like:
  //   | Marketing | Build | Date       | Notes ... |
  //   |-----------|-------|------------|-----------|
  //   | 1.0       | 44    | 2026-05-01 | ...       |
  //
  // We insert the new row immediately after the header separator (the
  // `|---|---|---|---|` line) so the most recent build is at the top.
  const lines = doc.split("\n");
  // Use the iterator's own index (not `indexOf(l)`) so we can't be fooled by
  // an identical separator line appearing earlier in the document.
  const separatorIdx = lines.findIndex(
    (l, i) =>
      l.startsWith("|---") && (lines[i - 1] ?? "").startsWith("| Marketing"),
  );
  if (separatorIdx === -1) {
    fail(
      `could not find the build-history table header in ${MOBILE_BUILD_MD_PATH}. ` +
        `Looked for a "| Marketing | Build | Date | Notes |" header followed by ` +
        `a "|---|---|---|---|" separator.`,
    );
  }
  const headerRow = lines[separatorIdx - 1]!;
  const separatorRow = lines[separatorIdx]!;
  // Match the column widths of the header so the table stays aligned when
  // someone reads the markdown source. Pad each cell to the width of the
  // corresponding header cell.
  const headerCells = headerRow
    .split("|")
    .slice(1, -1)
    .map((c) => c.length);
  const cells = ["1.0", String(newBuild), date, "TODO: describe this build"];
  const padded = cells.map((c, i) => ` ${c.padEnd((headerCells[i] ?? c.length + 2) - 1, " ")}`);
  const newRow = `|${padded.join("|")}|`;
  const before = lines.slice(0, separatorIdx + 1);
  const after = lines.slice(separatorIdx + 1);
  return [...before, newRow, ...after].join("\n");
}

function main(): void {
  const pbxproj = readFileSync(PBXPROJ_PATH, "utf8");
  const current = readCurrentBuildNumber(pbxproj);
  const next = current + 1;
  const updatedPbxproj = bumpPbxproj(pbxproj, current, next);

  const doc = readFileSync(MOBILE_BUILD_MD_PATH, "utf8");
  const date = todayUtcISODate();
  const updatedDoc = prependHistoryRow(doc, next, date);

  writeFileSync(PBXPROJ_PATH, updatedPbxproj);
  writeFileSync(MOBILE_BUILD_MD_PATH, updatedDoc);

  console.log(`bump-ios-build: CURRENT_PROJECT_VERSION ${current} -> ${next}`);
  console.log(`bump-ios-build: prepended row to MOBILE_BUILD.md (${date})`);
  console.log("");
  console.log("Next steps (on your Mac):");
  console.log(
    "  1. Edit the new row in artifacts/communitas/resources/MOBILE_BUILD.md",
  );
  console.log("     and replace 'TODO: describe this build' with a real note.");
  console.log("  2. VITE_API_URL=https://members.lionsnotsheepbrotherhood.com \\");
  console.log("       pnpm --filter @workspace/communitas run cap:sync");
  console.log("  3. pnpm --filter @workspace/communitas exec cap open ios");
  console.log(
    "  4. In Xcode: select 'Any iOS Device (arm64)' -> Product -> Archive",
  );
  console.log("  5. Distribute App -> App Store Connect -> Upload");
}

main();
