#!/usr/bin/env node
// Copies platform-specific lightningcss binaries to where lightningcss expects
// them. pnpm's virtual store isolates packages so lightningcss can't find its
// platform binary via require('lightningcss-darwin-arm64') — this script
// bridges that gap by copying the .node file into place after every install.

const fs = require('fs');
const path = require('path');

const STORE = path.join(__dirname, '..', 'node_modules', '.pnpm');

if (!fs.existsSync(STORE)) {
  process.exit(0);
}

const entries = fs.readdirSync(STORE);

const lcEntry = entries.find(
  e => /^lightningcss@/.test(e) && !e.includes('darwin') && !e.includes('linux') && !e.includes('win') && !e.includes('android') && !e.includes('freebsd')
);

if (!lcEntry) {
  process.exit(0);
}

const lcDir = path.join(STORE, lcEntry, 'node_modules', 'lightningcss');

const platforms = [
  ['lightningcss-darwin-arm64', 'lightningcss.darwin-arm64.node'],
  ['lightningcss-darwin-x64', 'lightningcss.darwin-x64.node'],
  ['lightningcss-linux-x64-gnu', 'lightningcss.linux-x64-gnu.node'],
  ['lightningcss-linux-arm64-gnu', 'lightningcss.linux-arm64-gnu.node'],
];

let fixed = 0;
for (const [pkg, nodeFile] of platforms) {
  const dst = path.join(lcDir, nodeFile);
  if (fs.existsSync(dst)) continue;

  const pkgEntry = entries.find(e => e.startsWith(pkg + '@'));
  if (!pkgEntry) continue;

  const src = path.join(STORE, pkgEntry, 'node_modules', pkg, nodeFile);
  if (!fs.existsSync(src)) continue;

  fs.copyFileSync(src, dst);
  console.log(`fix-lightningcss: copied ${nodeFile}`);
  fixed++;
}

if (fixed === 0 && process.env.VERBOSE_POSTINSTALL) {
  console.log('fix-lightningcss: all binaries already in place');
}
