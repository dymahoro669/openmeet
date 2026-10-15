import type { ContributeItem, Platform } from '../manifest/schema';

/**
 * Extension-point registry — the WeMeet `contributes` contract (docs 03 §4)
 * expressed as a runtime DI registry:
 *
 *   contributesid[]          → declare()
 *   contributes{point:[…]}   → contribute()
 *   "contributes:app.toolbar": [] (declare interest)   → onChange()
 *
 * Point id grammar: `[<owner>:]contributes:<domain>.<point>`
 * Extension id grammar: `[<module>:]extension:<domain>.<name>`
 */
export interface Contribution {
  /** Module that contributed the item. */
  module: string;
  /** Extension point this item went into. */
  pointId: string;
  item: ContributeItem;
}

export class UnknownPlatformError extends Error {
  constructor(public readonly platform: string) {
    super(`unknown platform: ${platform}`);
    this.name = 'UnknownPlatformError';
  }
}

export interface RegistryOptions {
  /** Host platform used for contribution filtering; undefined matches all. */
  platform?: Platform;
}

export class ExtensionPointRegistry {
  private readonly declared = new Map<string, string>();
  private readonly contributions = new Map<string, Contribution[]>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly anyListeners = new Set<() => void>();

  constructor(private readonly options: RegistryOptions = {}) {}

  /** A module claims ownership of an extension point. */
  declare(pointId: string, ownerModule: string): void {
    this.declared.set(pointId, ownerModule);
  }

  /**
   * Register contributions. Items whose `platform` excludes the host
   * platform are dropped; items without `platform` always match.
   */
  contribute(pointId: string, items: ContributeItem[], module: string): void {
    const accepted = items.filter((item) => this.matchesPlatform(item));
    if (accepted.length === 0) return;

    const list = this.contributions.get(pointId) ?? [];
    list.push(...accepted.map((item) => ({ module, pointId, item })));
    this.contributions.set(pointId, list);
    this.notify(pointId);
  }

  /** All contributions to a point, in registration order. */
  get(pointId: string): Contribution[] {
    return [...(this.contributions.get(pointId) ?? [])];
  }

  /** Convenience: just the extension ids contributed to a point. */
  extensionIds(pointId: string): string[] {
    return this.get(pointId).map((c) => c.item.extension);
  }

  /** The module that declared ownership of a point, if any. */
  ownerOf(pointId: string): string | undefined {
    return this.declared.get(pointId);
  }

  declaredPoints(): string[] {
    return [...this.declared.keys()].sort();
  }

  /** "Declare interest" — subscribe to future contributions. */
  onChange(pointId: string, fn: () => void): () => void {
    const set = this.listeners.get(pointId) ?? new Set<() => void>();
    set.add(fn);
    this.listeners.set(pointId, set);
    return () => set.delete(fn);
  }

  /** Subscribe to contributions on any point (host-level UI refresh). */
  onAnyChange(fn: () => void): () => void {
    this.anyListeners.add(fn);
    return () => this.anyListeners.delete(fn);
  }

  private matchesPlatform(item: ContributeItem): boolean {
    const platforms = item.platform ?? item.support;
    if (!platforms || platforms.length === 0) return true;
    const host = this.options.platform;
    if (!host) return true;
    return platforms.includes(host);
  }

  private notify(pointId: string): void {
    for (const fn of this.listeners.get(pointId) ?? []) fn();
    for (const fn of this.anyListeners) fn();
  }
}
