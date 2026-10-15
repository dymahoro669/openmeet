import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type {
  LoadedModule,
  ModuleContext,
  ModuleFactory,
} from './types';
import { ModuleLoadError } from './types';

const cache = new Map<string, ModuleFactory>();

// The kernel compiles to CommonJS, where tsc's transpiled `import(url)` would
// call require() with a file:// URL and fail; require the entry through a
// scope rooted at this file instead. (Revisit if modules ever ship as ESM.)
const nodeRequire = createRequire(__filename);

/** WeMeet analogue: GetModuleHandleA("wemeet_process.dll") — cache first. */
function cached(entryFile: string): ModuleFactory | undefined {
  return cache.get(entryFile);
}

/**
 * WeMeet analogue: LoadLibraryExW + GetProcAddress("CreateWMModule"/
 * "DestroyWMModule") (docs 02 §4.1). The entry file must export
 * `createModule`; `destroyModule` is optional.
 */
export async function loadModule(moduleDir: string): Promise<ModuleFactory> {
  const entryFile = path.join(moduleDir, 'index.js');
  if (!fs.existsSync(entryFile)) {
    throw new ModuleLoadError('not-found', moduleDir);
  }

  const hit = cached(entryFile);
  if (hit) return hit;

  let mod: Record<string, unknown>;
  try {
    mod = nodeRequire(entryFile) as Record<string, unknown>;
  } catch (e) {
    throw new ModuleLoadError('not-found', moduleDir, e);
  }

  if (typeof mod['createModule'] !== 'function') {
    throw new ModuleLoadError('missing-factory', moduleDir);
  }

  const factory: ModuleFactory = {
    createModule: mod['createModule'] as ModuleFactory['createModule'],
    destroyModule:
      typeof mod['destroyModule'] === 'function'
        ? (mod['destroyModule'] as ModuleFactory['destroyModule'])
        : undefined,
  };
  cache.set(entryFile, factory);
  return factory;
}

/**
 * WeMeet analogue of FUN_14007ffe0 (docs 02 §4.2): create → log identity →
 * init → run. Failures surface as ModuleLoadError, never a silent partial
 * load.
 */
export async function bootstrapModule(
  factory: ModuleFactory,
  ctx: ModuleContext,
  kind = 0,
  param: unknown = null,
): Promise<LoadedModule> {
  let instance;
  try {
    instance = factory.createModule(kind, param);
  } catch (e) {
    throw new ModuleLoadError('factory-failed', ctx.manifest.name, e);
  }

  const type = instance.moduleType();
  const process = instance.processName();
  ctx.log(`---- Load module finish ----  type: ${type}  process: ${process}`);

  try {
    await instance.init(ctx);
    await instance.run?.();
  } catch (e) {
    factory.destroyModule?.(instance);
    throw new ModuleLoadError('factory-failed', ctx.manifest.name, e);
  }

  return {
    factory,
    instance,
    dispose() {
      try {
        instance.dispose?.();
      } finally {
        factory.destroyModule?.(instance);
      }
    },
  };
}
