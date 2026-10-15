#!/usr/bin/env node
/**
 * Package the built app into a *versioned runtime* directory — the WeMeet
 * pattern (P1 in docs/01 §1: a thin launcher next to versioned runtime
 * folders, so versions can coexist and roll back).
 *
 *   runtime/
 *     active.json          ← launcher reads this
 *     0.1.0/
 *       runtime.json       ← manifest of what this runtime contains
 *       app/
 *         dist/            ← staged feature modules
 *         resources/       ← services.json
 *       shell/
 *         package.json     ← main: dist/main.js
 *         dist/            ← compiled main/preload/protocol/…
 *         renderer/        ← static renderer page
 *         node_modules/    ← the runtime's own dependency closure
 *
 * Usage: node tools/make-runtime.mjs [--channel X] [--platform Y]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RUNTIME_ROOT = path.join(ROOT, 'runtime');

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const target = {
  channel: argValue('--channel') ?? process.env.OPENMEET_CHANNEL ?? 'Default',
  platform: argValue('--platform') ?? process.env.OPENMEET_PLATFORM ?? 'Windows',
};

const pkg = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'),
);
const version = pkg.version ?? '0.0.0';
const outDir = path.join(RUNTIME_ROOT, version);

/** Copy a directory tree, skipping build/test noise and nested node_modules. */
function copyTree(src, dest, skip = new Set()) {
  let n = 0;
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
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

for (const required of [
  path.join(ROOT, 'apps/desktop/dist'),
  path.join(ROOT, 'packages/shell/dist'),
]) {
  if (!fs.existsSync(required)) {
    console.error(`[runtime] missing build output: ${required} — run npm run build`);
    process.exit(1);
  }
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// app/ — staged feature modules + app resources
const appDist = path.join(outDir, 'app', 'dist');
fs.mkdirSync(path.dirname(appDist), { recursive: true });
let files = copyTree(path.join(ROOT, 'apps/desktop/dist'), appDist);
const appResources = path.join(ROOT, 'apps/desktop/resources');
if (fs.existsSync(appResources)) {
  files += copyTree(appResources, path.join(outDir, 'app', 'resources'));
}

// shell/ — compiled main process + renderer + a self-contained package.json
const shellDir = path.join(outDir, 'shell');
fs.mkdirSync(shellDir, { recursive: true });
files += copyTree(path.join(ROOT, 'packages/shell/dist'), path.join(shellDir, 'dist'), new Set(['*.map']));
files += copyTree(path.join(ROOT, 'packages/shell/renderer'), path.join(shellDir, 'renderer'));

fs.writeFileSync(
  path.join(shellDir, 'package.json'),
  `${JSON.stringify(
    {
      name: 'openmeet-runtime-shell',
      version,
      private: true,
      main: 'dist/main.js',
      dependencies: {
        '@openmeet/kernel': version,
        '@openmeet/bridge': version,
        '@openmeet/resources': version,
        'sql.js': '^1.15.0',
      },
    },
    null,
    2,
  )}\n`,
);

// shell/node_modules — the runtime's dependency closure (no dev deps)
const nm = path.join(shellDir, 'node_modules');
fs.mkdirSync(path.join(nm, '@openmeet'), { recursive: true });
for (const pkgName of ['kernel', 'bridge', 'resources']) {
  files += copyTree(path.join(ROOT, 'packages', pkgName), path.join(nm, '@openmeet', pkgName), new Set(['src', 'test', 'tsconfig.json', 'tsconfig.tsbuildinfo']));
}

// Third-party runtime dependencies, resolved transitively: npm hoists most of
// werift's dependencies to the repo root, and the packaged app has no npm
// install step, so the *whole* closure has to be staged (werift alone pulls in
// @fidm/x509, @noble/curves, mediabunny, multicast-dns, tweetnacl, …).
const RUNTIME_DEPS = ['sql.js', 'zod', 'ws', 'werift'];
const staged = new Set();
function stagePackage(name, fromDir) {
  if (staged.has(name)) return;
  const dir = path.join(fromDir, name);
  if (!fs.existsSync(dir)) {
    console.warn(`[runtime] dependency not found: ${name} (under ${fromDir})`);
    return;
  }
  staged.add(name);
  const dest = path.join(nm, name);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  files += copyTree(dir, dest);
  const manifestPath = path.join(dir, 'package.json');
  if (!fs.existsSync(manifestPath)) return;
  const { dependencies } = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  for (const dep of Object.keys(dependencies ?? {})) {
    // A nested copy lives inside the parent tree that copyTree already took,
    // but it still has to be *walked*: werift ships its own `debug`, whose own
    // dependency (`ms`) is hoisted to the repo root and would otherwise be
    // missing from the runtime closure ("Cannot find module 'ms'" at boot).
    const nested = path.join(dir, 'node_modules', dep);
    stagePackage(dep, fs.existsSync(nested) ? path.join(dir, 'node_modules') : path.join(ROOT, 'node_modules'));
  }
}
for (const dep of RUNTIME_DEPS) stagePackage(dep, path.join(ROOT, 'node_modules'));

// manifest of this runtime
const modules = fs
  .readdirSync(appDist, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .flatMap((group) =>
    fs
      .readdirSync(path.join(appDist, group.name), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((mod) => `${group.name}/${mod.name}`),
  )
  .sort();

const runtimeManifest = {
  name: 'openmeet-runtime',
  version,
  builtAt: new Date().toISOString(),
  target,
  electron: JSON.parse(
    fs.readFileSync(path.join(ROOT, 'packages/shell/package.json'), 'utf-8'),
  ).devDependencies.electron,
  modules,
};
fs.writeFileSync(
  path.join(outDir, 'runtime.json'),
  `${JSON.stringify(runtimeManifest, null, 2)}\n`,
);

// launcher pointer
fs.mkdirSync(RUNTIME_ROOT, { recursive: true });
fs.writeFileSync(
  path.join(RUNTIME_ROOT, 'active.json'),
  `${JSON.stringify({ version, path: version, updatedAt: runtimeManifest.builtAt }, null, 2)}\n`,
);

console.log(
  `[runtime] ${version} ready — ${files} files, ${modules.length} modules ` +
    `(channel=${target.channel} platform=${target.platform})`,
);
for (const m of modules) console.log(`[runtime]   ${m}`);
console.log(`[runtime] active → runtime/active.json (${version})`);
