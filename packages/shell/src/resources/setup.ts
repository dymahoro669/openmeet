import path from 'node:path';
import { app, nativeTheme, screen } from 'electron';
import {
  densityOf,
  resolveResource,
  scanModuleResources,
  type InterpolationParams,
  type ResourceEntry,
  type ResourceEnv,
} from '@openmeet/resources';

export interface ResolvedResource {
  url: string;
  entry: ResourceEntry;
  env: ResourceEnv;
}

export interface ResourceRuntime {
  env(): ResourceEnv;
  formatString(module: string, key: string, params?: InterpolationParams): string;
  resolve(module: string, name: string): ResolvedResource;
  localesOf(module: string): string[];
}

/**
 * Per-module i18n + qualifier assets (WeMeet analogue: `module.res` +
 * `nxres/resources.fb`, docs 04 §1/§4). Environment follows the OS:
 * theme from `nativeTheme`, language from `app.getLocale()`, density from
 * the primary display scale factor.
 */
export function startResources(
  modulesRoot: string,
  log: (message: string, ...rest: unknown[]) => void,
): ResourceRuntime {
  const scan = scanModuleResources(modulesRoot, 'en');
  for (const issue of scan.issues) {
    log('resource issue:', issue.module, issue.file, issue.message);
  }

  const modules = new Map(scan.resources.map((r) => [r.module, r]));
  log(
    `resources: ${
      scan.resources.map((r) => `${r.module}(${r.locales.join('/') || 'no-i18n'})`).join(' ') ||
      'none'
    }`,
  );

  const env = (): ResourceEnv => ({
    dark: nativeTheme.shouldUseDarkColors,
    lang: app.getLocale(),
    density: densityOf(screen.getPrimaryDisplay().scaleFactor),
  });

  const requireModule = (module: string) => {
    const found = modules.get(module);
    if (!found) throw new Error(`no resources for module: ${module}`);
    return found;
  };

  return {
    env,
    formatString(module, key, params) {
      const found = requireModule(module);
      return found.strings.format(env().lang, key, params);
    },
    resolve(module, name) {
      const found = requireModule(module);
      const current = env();
      const entry = resolveResource(found.assets, name, current);
      const url = `openmeet://app/modules/${found.group}/${found.module}/assets/${entry.path}`;
      return { url, entry, env: current };
    },
    localesOf(module) {
      return requireModule(module).locales;
    },
  };
}

/** URL for an arbitrary file inside a module directory (e.g. images shipped
 *  outside the res.json index). */
export function moduleFileUrl(
  modulesRoot: string,
  moduleDir: string,
  relative: string,
): string {
  const rel = path.relative(modulesRoot, moduleDir).split(path.sep).join('/');
  return `openmeet://app/modules/${rel}/${relative}`;
}
