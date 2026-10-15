#!/usr/bin/env node
/**
 * Stage the electron-builder project root from the active runtime.
 *
 * electron-builder needs a single directory with a package.json whose `main`
 * points at the Electron entry, so we assemble one that mirrors the runtime
 * layout:
 *
 *   packaging/
 *     package.json   main: shell/dist/main.js
 *     shell/         (from runtime/<v>/shell)
 *     app/           (from runtime/<v>/app)
 *     runtime.json   (provenance of what was packaged)
 *
 * Usage: node tools/make-package-root.mjs [--version X]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RUNTIME_ROOT = path.join(ROOT, 'runtime');
const OUT = path.join(ROOT, 'packaging');

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  if (i >= 0) return process.argv[i + 1];
  const inline = process.argv.find((a) => a.startsWith(`${flag}=`));
  return inline ? inline.slice(flag.length + 1) : undefined;
}

const activeFile = path.join(RUNTIME_ROOT, 'active.json');
if (!fs.existsSync(activeFile)) {
  console.error('[package-root] no runtime found — run `npm run runtime` first');
  process.exit(1);
}
const active = JSON.parse(fs.readFileSync(activeFile, 'utf-8'));
const version = argValue('--version') ?? active.version;
const runtimeDir = path.join(RUNTIME_ROOT, version);

if (!fs.existsSync(runtimeDir)) {
  console.error(`[package-root] runtime ${version} not installed`);
  process.exit(1);
}

function copyTree(src, dest, skip = new Set()) {
  let n = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(to, { recursive: true });
      n += copyTree(from, to, skip);
      continue;
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    n += 1;
  }
  return n;
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// packaging/ is wiped and rebuilt on every run, so the electron-builder
// config lives in the repo root (source of truth) and is copied in here —
// electron-builder resolves `-c` relative to --projectDir, which *is* this
// directory.
const BUILDER_CONFIG = path.join(ROOT, 'electron-builder.yml');
if (fs.existsSync(BUILDER_CONFIG)) {
  fs.copyFileSync(BUILDER_CONFIG, path.join(OUT, 'electron-builder.yml'));
}

let files = copyTree(path.join(runtimeDir, 'shell'), path.join(OUT, 'shell'));
files += copyTree(path.join(runtimeDir, 'app'), path.join(OUT, 'app'));
fs.copyFileSync(
  path.join(runtimeDir, 'runtime.json'),
  path.join(OUT, 'runtime.json'),
);
files += 1;

const manifest = JSON.parse(fs.readFileSync(path.join(runtimeDir, 'runtime.json'), 'utf-8'));

// electron-builder needs the *exact* Electron version (it downloads
// platform-specific binaries for one release); the range recorded in the
// runtime manifest is not enough.
const electronVersion = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'node_modules/electron/package.json'), 'utf-8'),
).version;
fs.writeFileSync(
  path.join(OUT, 'package.json'),
  `${JSON.stringify(
    {
      name: 'openmeet',
      productName: 'OpenMeet',
      version: manifest.version,
      description: 'OpenMeet — modular meeting app (architecture reimplementation study)',
      author: 'OpenMeet study build',
      license: 'MIT',
      private: true,
      main: 'shell/dist/main.js',
      // electron-builder resolves the Electron runtime from this range;
      // packaging/ deliberately carries no node_modules.
      devDependencies: {
        electron: electronVersion,
      },
      // Declared for provenance; the app resolves everything under app/ at
      // runtime (packages/shell/src/main.ts :: resolveAppDir).
      openmeetRuntime: {
        builtAt: manifest.builtAt,
        channel: manifest.target.channel,
        platform: manifest.target.platform,
        modules: manifest.modules,
      },
    },
    null,
    2,
  )}\n`,
);

console.log(
  `[package-root] staging packaging/ from runtime ${manifest.version} — ${files} files, ` +
    `${manifest.modules.length} modules`,
);
