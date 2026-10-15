import type { EventBus } from '../events/bus';
import type { ModuleManifest, Platform } from '../manifest/schema';
import { ModuleLoadError } from './types';

/**
 * Activation engine — the `activation_events` lazy-load contract (docs 03 §5)
 *
 *   eager module  → no `activation_events`, or `auto_load` present
 *   lazy module   → loaded the first time any of its triggers fires
 *
 * WeMeet's exact eager/lazy split was not statically determinable (docs
 * 99-unknowns.md #1.7); this policy is the reimplementation's own choice.
 */
export interface PendingModule {
  manifest: ModuleManifest;
  dir: string;
}

export type ModuleLoader = (mod: PendingModule) => Promise<void>;

export interface ActivationOptions {
  /** Host platform for trigger filtering; undefined matches all. */
  platform?: Platform;
}

/** Triggers declared by a manifest, normalized to event names, filtered by
 *  host platform. */
export function triggersOf(
  manifest: ModuleManifest,
  platform?: Platform,
): string[] {
  const out: string[] = [];
  for (const entry of manifest.activation_events ?? []) {
    if (typeof entry === 'string') {
      out.push(entry);
      continue;
    }
    if (!platform || !entry.platform || entry.platform.includes(platform)) {
      out.push(entry.event);
    }
  }
  return out;
}

/** Eager when the manifest asks for it: no triggers, or explicit auto_load. */
export function isEagerManifest(manifest: ModuleManifest): boolean {
  return (
    (manifest.activation_events?.length ?? 0) === 0 ||
    manifest.auto_load !== undefined
  );
}

export class DuplicateModuleError extends Error {
  constructor(public readonly moduleName: string) {
    super(`module already registered: ${moduleName}`);
    this.name = 'DuplicateModuleError';
  }
}

export class ActivationEngine {
  private readonly eager: PendingModule[] = [];
  private readonly lazy = new Map<string, PendingModule>();
  private readonly loadedNames = new Set<string>();
  private readonly unsubs: (() => void)[] = [];

  constructor(
    private readonly bus: EventBus,
    private readonly load: ModuleLoader,
    private readonly options: ActivationOptions = {},
  ) {}

  /**
   * Queue a module. Eager modules are loaded by `activateEager()`; lazy
   * modules subscribe to their triggers and load on first fire.
   */
  add(mod: PendingModule): 'eager' | 'lazy' {
    const name = mod.manifest.name;
    if (this.eager.some((m) => m.manifest.name === name) || this.lazy.has(name)) {
      throw new DuplicateModuleError(name);
    }

    if (isEagerManifest(mod.manifest)) {
      this.eager.push(mod);
      return 'eager';
    }

    this.lazy.set(name, mod);
    for (const trigger of triggersOf(mod.manifest, this.options.platform)) {
      this.unsubs.push(
        this.bus.on(trigger, () => {
          void this.activateNow(name);
        }),
      );
    }
    return 'lazy';
  }

  /** Load every eager module; resolves even if some fail (errors are
   *  returned per module, never thrown wholesale). */
  async activateEager(): Promise<{ name: string; error: unknown }[]> {
    const queue = this.eager.splice(0);
    const failures: { name: string; error: unknown }[] = [];
    for (const mod of queue) {
      try {
        await this.loadNow(mod);
      } catch (e) {
        failures.push({ name: mod.manifest.name, error: e });
      }
    }
    return failures;
  }

  /** Force-activate a module now (idempotent). Also called on trigger fire. */
  async activateNow(name: string): Promise<boolean> {
    const queued = this.lazy.get(name) ?? this.eager.find((m) => m.manifest.name === name);
    if (!queued) return this.loadedNames.has(name);
    this.lazy.delete(name);
    this.eager.splice(
      this.eager.findIndex((m) => m.manifest.name === name),
      1,
    );
    await this.loadNow(queued);
    return true;
  }

  /** Fire an event and wait for any activations it causes. */
  async trigger(event: string, payload?: unknown): Promise<void> {
    await this.bus.emitAsync(event, payload);
  }

  isLoaded(name: string): boolean {
    return this.loadedNames.has(name);
  }

  pending(): string[] {
    return [
      ...this.eager.map((m) => m.manifest.name),
      ...this.lazy.keys(),
    ].sort();
  }

  /** Stop listening for triggers (queued lazy modules stay pending). */
  dispose(): void {
    for (const unsub of this.unsubs.splice(0)) unsub();
  }

  private async loadNow(mod: PendingModule): Promise<void> {
    const name = mod.manifest.name;
    if (this.loadedNames.has(name)) return;
    this.loadedNames.add(name);
    try {
      await this.load(mod);
    } catch (e) {
      this.loadedNames.delete(name);
      throw e instanceof ModuleLoadError
        ? e
        : new ModuleLoadError('factory-failed', name, e);
    }
  }
}
