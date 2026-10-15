import fs from 'node:fs';
import path from 'node:path';
import {
  validateManifest,
  type ManifestIssue,
  type ModuleManifest,
} from './schema';

export interface ScannedModule {
  manifest: ModuleManifest;
  /** Absolute directory holding manifest.json and the compiled entry. */
  dir: string;
}

export interface ScanFailure {
  file: string;
  issues: ManifestIssue[];
}

export interface ScanResult {
  modules: ScannedModule[];
  failures: ScanFailure[];
}

/**
 * Discover modules under `<root>/<group>/<name>/manifest.json` — the same
 * two-level layout WeMeet uses under `modules/` (docs 03 §1).
 */
export function scanModules(root: string): ScanResult {
  const modules: ScannedModule[] = [];
  const failures: ScanFailure[] = [];

  if (!fs.existsSync(root)) {
    return { modules, failures };
  }

  for (const groupDir of listDirs(root)) {
    for (const moduleDir of listDirs(groupDir)) {
      const file = path.join(moduleDir, 'manifest.json');
      if (!fs.existsSync(file)) continue;

      let raw: unknown;
      try {
        raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
      } catch (e) {
        failures.push({
          file,
          issues: [{ path: '', message: `invalid JSON: ${String(e)}` }],
        });
        continue;
      }

      const validation = validateManifest(raw);
      if (validation.ok) {
        modules.push({ manifest: validation.manifest, dir: moduleDir });
      } else {
        failures.push({ file, issues: validation.issues });
      }
    }
  }

  return { modules, failures };
}

function listDirs(dir: string): string[] {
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
