#!/usr/bin/env node
/**
 * Thin launcher — reads runtime/active.json and starts that runtime, mirroring
 * WeMeet's `wemeetapp.exe` → versioned runtime handoff (docs/01 §1, §4).
 *
 * The launcher is intentionally dumb: it selects a version, resolves the
 * Electron binary, and execs it with OPENMEET_ROOT pointing at the runtime.
 * Upgrading/rolling back = repointing active.json, no launcher change.
 *
 * Usage:
 *   node tools/launch.mjs                 # start the active runtime
 *   node tools/launch.mjs --version 0.1.0 # start a specific runtime
 *   node tools/launch.mjs --list          # list installed runtimes
 *   node tools/launch.mjs --fake-media    # pass Chromium fake-device flags
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RUNTIME_ROOT = path.join(ROOT, 'runtime');

// Accept both `--flag value` and `--flag=value`.
function argValue(flag) {
  const i = process.argv.indexOf(flag);
  if (i >= 0) return process.argv[i + 1];
  const inline = process.argv.find((a) => a.startsWith(`${flag}=`));
  return inline ? inline.slice(flag.length + 1) : undefined;
}
const has = (flag) =>
  process.argv.includes(flag) ||
  process.argv.some((a) => a.startsWith(`${flag}=`));

if (has('--list')) {
  const active = fs.existsSync(path.join(RUNTIME_ROOT, 'active.json'))
    ? JSON.parse(fs.readFileSync(path.join(RUNTIME_ROOT, 'active.json'), 'utf-8'))
    : null;
  const installed = fs.existsSync(RUNTIME_ROOT)
    ? fs
        .readdirSync(RUNTIME_ROOT, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
    : [];
  console.log('installed runtimes:', installed.join(', ') || '(none)');
  console.log('active:', active ? `${active.version} (${active.updatedAt})` : '(none)');
  process.exit(0);
}

const requested = argValue('--version');
const activeFile = path.join(RUNTIME_ROOT, 'active.json');
let selected;
if (requested) {
  selected = { version: requested, path: requested };
} else if (fs.existsSync(activeFile)) {
  selected = JSON.parse(fs.readFileSync(activeFile, 'utf-8'));
} else {
  console.error('[launch] no runtime found — run `npm run runtime` first');
  process.exit(1);
}

const runtimeDir = path.join(RUNTIME_ROOT, selected.path);
const shellDir = path.join(runtimeDir, 'shell');
if (!fs.existsSync(shellDir)) {
  console.error(`[launch] runtime ${selected.version} is incomplete (${shellDir} missing)`);
  process.exit(1);
}

const manifest = JSON.parse(
  fs.readFileSync(path.join(runtimeDir, 'runtime.json'), 'utf-8'),
);

// Resolve the Electron binary from the installed dependency.
const electronPkg = path.join(ROOT, 'node_modules', 'electron');
const electronPathFile = path.join(electronPkg, 'path.txt');
if (!fs.existsSync(electronPathFile)) {
  console.error('[launch] electron is not installed (npm install)');
  process.exit(1);
}
const electronBin = path.join(
  electronPkg,
  'dist',
  fs.readFileSync(electronPathFile, 'utf-8').trim(),
);

const args = [shellDir];
if (has('--fake-media')) {
  args.push('--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream');
}
const debugPort = argValue('--remote-debugging-port');
if (debugPort) {
  args.push(`--remote-debugging-port=${debugPort}`);
}

console.log(
  `[launch] runtime ${manifest.version} (${manifest.builtAt}) ` +
    `channel=${manifest.target.channel} platform=${manifest.target.platform} ` +
    `modules=${manifest.modules.length}`,
);

const child = spawn(electronBin, args, {
  cwd: shellDir,
  stdio: 'inherit',
  env: { ...process.env, OPENMEET_ROOT: runtimeDir, OPENMEET_VERSION: manifest.version },
});

child.on('exit', (code, signal) => {
  if (signal) {
    console.log(`[launch] runtime exited on ${signal}`);
    process.exit(0);
  }
  process.exit(code ?? 0);
});
