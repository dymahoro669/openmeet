#!/usr/bin/env node
/**
 * Stage modules into `apps/desktop/dist`:
 *   1. read every `apps/desktop/modules/<group>/<name>/manifest.json`
 *   2. drop modules excluded for this build target (manifest `exclude_build`,
 *      docs 03 §6) — channel/platform come from OPENMEET_CHANNEL /
 *      OPENMEET_PLATFORM, defaulting to Default/Windows
 *   3. copy the compiled entry (dist/<group>/<name>/index.js) plus every
 *      non-code asset (manifest.json, page.*, i18n/**, assets/**)
 *   4. prune dist entries for excluded modules so a previous build's leftovers
 *      cannot survive into this one
 *
 * tsc compiles all modules (it cannot know the target); staging is where the
 * exclusion is applied.
 *
 * The `exclusionReason` logic below is mirrored from
 * packages/kernel/src/build/filter.ts so this script stays dependency-free.
 * The kernel copy is unit-tested (packages/kernel/test/filter.test.ts); this
 * copy is verified by the four-target matrix documented in docs/08-roadmap.md.
 *
 * Usage:
 *   node tools/stage-modules.mjs [--channel WeWork] [--platform Linux] [--dry]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(ROOT, 'apps', 'desktop', 'modules');
const DIST_ROOT = path.join(ROOT, 'apps', 'desktop', 'dist');
const ASSET_EXT = new Set(['.json', '.html', '.js', '.css', '.svg', '.png']);

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const target = {
  channel: argValue('--channel') ?? process.env.OPENMEET_CHANNEL ?? 'Default',
  platform: argValue('--platform') ?? process.env.OPENMEET_PLATFORM ?? 'Windows',
};
const dryRun = process.argv.includes('--dry');

// Exclusion rules mirrored from packages/kernel/src/build/filter.ts.
function exclusionReason(manifest) {
  for (const condition of manifest.exclude_build ?? []) {
    const channels = condition.channel ?? [];
    if (channels.length > 0 && channels.includes(target.channel)) {
      return `channel=${target.channel}`;
    }
    const platforms = condition.platform ?? [];
    if (platforms.length > 0 && platforms.includes(target.platform)) {
      return `platform=${target.platform}`;
    }
  }
  return null;
}

function listDirs(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => path.join(dir, e.name))
      .sort();
  } catch {
    return [];
  }
}

function copyTree(src, dest) {
  const entries = fs.readdirSync(src, { withFileTypes: true });
  let n = 0;
  for (const entry of entries) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(to, { recursive: true });
      n += copyTree(from, to);
      continue;
    }
    if (!ASSET_EXT.has(path.extname(entry.name).toLowerCase())) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    n += 1;
  }
  return n;
}

let included = 0;
let excluded = 0;
let copied = 0;
const excludedList = [];

for (const group of listDirs(SRC_ROOT)) {
  for (const moduleDir of listDirs(group)) {
    const groupName = path.basename(group);
    const moduleName = path.basename(moduleDir);
    const distDir = path.join(DIST_ROOT, groupName, moduleName);

    let manifest = null;
    try {
      manifest = JSON.parse(
        fs.readFileSync(path.join(moduleDir, 'manifest.json'), 'utf-8'),
      );
    } catch (e) {
      console.error(`[stage] unreadable manifest in ${groupName}/${moduleName}: ${e}`);
      excluded += 1;
      continue;
    }

    const reason = exclusionReason(manifest);
    if (reason) {
      excluded += 1;
      excludedList.push(`${groupName}/${moduleName} (${reason})`);
      if (fs.existsSync(distDir) && !dryRun) fs.rmSync(distDir, { recursive: true });
      continue;
    }

    if (!fs.existsSync(path.join(distDir, 'index.js'))) {
      console.error(
        `[stage] missing compiled entry for ${groupName}/${moduleName} — run tsc first`,
      );
      process.exitCode = 1;
      continue;
    }

    included += 1;
    if (dryRun) continue;
    fs.mkdirSync(distDir, { recursive: true });
    copied += copyTree(moduleDir, distDir);
  }
}

console.log(
  `[stage] target channel=${target.channel} platform=${target.platform} — ` +
    `included=${included} excluded=${excluded} assets=${copied}${dryRun ? ' (dry)' : ''}`,
);
for (const line of excludedList) console.log(`[stage]   dropped ${line}`);
