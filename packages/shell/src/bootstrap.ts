import path from 'node:path';
import {
  ActivationEngine,
  bootstrapModule,
  EventBus,
  ExtensionPointRegistry,
  loadModule,
  scanModules,
  SchemeRouter,
  type LoadedModule,
  type ManifestIssue,
} from '@openmeet/kernel';

export interface BootResult {
  router: SchemeRouter;
  bus: EventBus;
  extensions: ExtensionPointRegistry;
  engine: ActivationEngine;
  loaded: LoadedModule[];
  invalidManifests: { file: string; issues: ManifestIssue[] }[];
  failedModules: { name: string; error: string }[];
}

/**
 * WeMeet analogue of the bootstrap chain (docs 01 §4 steps ⑧–⑨):
 * scan manifests → queue eager/lazy activation → register schemes on
 * activation → dispatch the first scheme.
 */
export async function bootstrapModules(modulesRoot: string): Promise<BootResult> {
  const log = (...rest: unknown[]): void =>
    console.log('[openmeet]', ...rest);

  const bus = new EventBus();
  const extensions = new ExtensionPointRegistry({ platform: 'desktop' });
  const router = new SchemeRouter();
  const loaded: LoadedModule[] = [];
  const failedModules: BootResult['failedModules'] = [];

  const scan = scanModules(modulesRoot);
  for (const f of scan.failures) {
    log('invalid manifest:', f.file, JSON.stringify(f.issues));
  }

  const engine = new ActivationEngine(
    bus,
    async (mod) => {
      const factory = await loadModule(mod.dir);
      const instance = await bootstrapModule(factory, {
        manifest: mod.manifest,
        resourceDir: mod.dir,
        events: bus,
        extensions,
        log,
      });
      loaded.push(instance);

      // Schemes become dispatchable only once the module code is loaded —
      // the same invariant WeMeet gets from its group DLL Activate().
      const docUrl = `openmeet://app/modules/${mod.manifest.group}/${mod.manifest.name}/page.html`;
      router.register(mod.manifest, async () => {
        await openPage(docUrl);
      });
    },
    { platform: 'desktop' },
  );

  for (const mod of scan.modules) {
    try {
      engine.add(mod);
    } catch (e) {
      failedModules.push({ name: mod.manifest.name, error: String(e) });
    }
  }

  const eagerFailures = await engine.activateEager();
  for (const f of eagerFailures) {
    failedModules.push({ name: f.name, error: String(f.error) });
    log('module load failed:', f.name, f.error);
  }

  log(
    `modules loaded=${loaded.length} pending=[${engine.pending().join(', ')}] ` +
      `invalid=${scan.failures.length} failed=${failedModules.length}`,
  );
  return {
    router,
    bus,
    extensions,
    engine,
    loaded,
    invalidManifests: scan.failures,
    failedModules,
  };
}

async function openPage(url: string): Promise<void> {
  // Lazy import keeps this module testable outside Electron.
  const { openModulePage } = await import('./windows');
  await openModulePage(url);
}
