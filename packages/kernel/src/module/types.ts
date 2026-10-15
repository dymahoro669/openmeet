import type { EventBus } from '../events/bus';
import type { ExtensionPointRegistry } from '../di/points';
import type { ModuleManifest } from '../manifest/schema';

/**
 * Module lifecycle contract — the TypeScript analogue of WeMeet's
 * `wemeet_process::WMModule` vtable (docs 02 §4.3):
 *
 *   vtbl+0x08 Initialize()  → init()
 *   vtbl+0x58 Process()     → processName()
 *   vtbl+0x60 Type()        → moduleType()
 *   vtbl+0x68 Run(i,i,i)    → run()
 *   DestroyWMModule()       → dispose()
 */
export interface ModuleContext {
  manifest: ModuleManifest;
  /** Module resource directory (the manifest.json / page.html folder). */
  resourceDir: string;
  /** Shared event bus (activation triggers + module-scene events). */
  events: EventBus;
  /** Extension-point registry for `contributes` (docs 03 §4). */
  extensions: ExtensionPointRegistry;
  log(message: string, ...rest: unknown[]): void;
}

export interface Module {
  moduleType(): string;
  processName(): string;
  init(ctx: ModuleContext): Promise<void> | void;
  run?(...args: number[]): void;
  dispose?(): void;
}

/** Named export a module entry file must provide (docs 07 §4.2). */
export interface ModuleFactory {
  createModule(kind: number, param: unknown): Module;
  destroyModule?(m: Module): void;
}

export type ModuleLoadErrorReason =
  | 'not-found'
  | 'missing-factory'
  | 'factory-failed';

export class ModuleLoadError extends Error {
  constructor(
    public readonly reason: ModuleLoadErrorReason,
    public readonly moduleName: string,
    public override readonly cause?: unknown,
  ) {
    const detail =
      cause instanceof Error ? `: ${cause.message}` : cause ? `: ${String(cause)}` : '';
    super(`load module ${moduleName} failed: ${reason}${detail}`);
    this.name = 'ModuleLoadError';
  }
}

export interface LoadedModule {
  factory: ModuleFactory;
  instance: Module;
  dispose(): void;
}
