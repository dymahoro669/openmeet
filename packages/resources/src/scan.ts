import fs from 'node:fs';
import path from 'node:path';
import { Strings, type LocaleBundle } from './i18n';
import type { ResourceIndex } from './qualifiers';

export interface ModuleResources {
  /** Logical name (the directory name under `<group>/`). */
  module: string;
  /** Parent group directory name. */
  group: string;
  /** Absolute directory holding i18n/ and assets/. */
  dir: string;
  strings: Strings;
  /** Assets index; empty when the module ships no res.json. */
  assets: ResourceIndex;
  /** Asset file paths are relative to this directory's assets/. */
  assetsDir: string;
  locales: string[];
}

export interface ScanIssue {
  module: string;
  file: string;
  message: string;
}

export interface ScanResult {
  resources: ModuleResources[];
  issues: ScanIssue[];
}

/**
 * Load per-module i18n bundles and asset index. Mirrors WeMeet's layout:
 * every module directory carries its own `module.res` (→ `i18n/*.json`) and
 * `nxres/resources.fb` (→ `assets/res.json`).
 */
export function scanModuleResources(
  modulesRoot: string,
  fallbackLocale = 'en',
): ScanResult {
  const resources: ModuleResources[] = [];
  const issues: ScanIssue[] = [];

  for (const group of listDirs(modulesRoot)) {
    for (const dir of listDirs(group)) {
      const module = path.basename(dir);
      const bundles: Record<string, LocaleBundle> = {};

      const i18nDir = path.join(dir, 'i18n');
      if (fs.existsSync(i18nDir)) {
        for (const file of fs.readdirSync(i18nDir)) {
          if (!file.endsWith('.json')) continue;
          const locale = path.basename(file, '.json');
          try {
            bundles[locale] = JSON.parse(
              fs.readFileSync(path.join(i18nDir, file), 'utf-8'),
            ) as LocaleBundle;
          } catch (e) {
            issues.push({ module, file, message: String(e) });
          }
        }
      }

      const assetsDir = path.join(dir, 'assets');
      const indexFile = path.join(assetsDir, 'res.json');
      let assets: ResourceIndex = {};
      if (fs.existsSync(indexFile)) {
        try {
          assets = JSON.parse(fs.readFileSync(indexFile, 'utf-8')) as ResourceIndex;
        } catch (e) {
          issues.push({ module, file: indexFile, message: String(e) });
        }
      }

      if (Object.keys(bundles).length === 0 && Object.keys(assets).length === 0) continue;

      resources.push({
        module,
        group: path.basename(path.dirname(dir)),
        dir,
        strings: new Strings(bundles, fallbackLocale),
        assets,
        assetsDir,
        locales: Object.keys(bundles).sort(),
      });
    }
  }

  return { resources, issues };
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
