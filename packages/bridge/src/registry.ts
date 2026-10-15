import {
  BridgeDeniedError,
  BridgeMethodNotFoundError,
  UnknownBridgeDomainError,
  type BridgeHandler,
  type BridgePlugin,
  type BridgeSenderContext,
} from './types';
import { isTrustedAppOrigin } from './security';

/**
 * Bridge registry — namespace plugins + per-origin API allowlist.
 *
 * Policy: first-party pages (`openmeet://app/…`) are trusted and may call
 * every registered method; any other origin may call only what its allowlist
 * entry grants (WeMeet analogue: the per-page API allow list, docs 05 §3.7).
 */
export interface CallOptions {
  sender?: unknown;
}

export class BridgeRegistry {
  private readonly plugins = new Map<string, BridgePlugin>();
  private readonly rules = new Map<string, string[]>();

  register(plugin: BridgePlugin): void {
    if (!plugin.domain) throw new Error('bridge plugin needs a domain');
    this.plugins.set(plugin.domain, plugin);
  }

  domains(): string[] {
    return [...this.plugins.keys()].sort();
  }

  /** Fully-qualified methods of a domain (`app.ping`). */
  methods(domain: string): string[] {
    const plugin = this.plugins.get(domain);
    if (!plugin) return [];
    return Object.keys(plugin.methods)
      .sort()
      .map((m) => `${domain}.${m}`);
  }

  /** Grant an origin the listed `domain.method` entries (or `domain.*`). */
  allow(origin: string, entries: string[]): void {
    const current = this.rules.get(origin) ?? [];
    this.rules.set(origin, [...new Set([...current, ...entries])]);
  }

  revoke(origin: string): void {
    this.rules.delete(origin);
  }

  allowedFor(origin: string): string[] {
    return [...(this.rules.get(origin) ?? [])];
  }

  /** Effective capability list for an origin (trusted pages see everything). */
  effectiveAllowlist(origin: string): string[] {
    if (isTrustedAppOrigin(origin)) {
      return this.domains().flatMap((d) => this.methods(d));
    }
    return this.allowedFor(origin);
  }

  async call(
    origin: string,
    domain: string,
    method: string,
    payload?: unknown,
    options: CallOptions = {},
  ): Promise<unknown> {
    const id = `${domain}.${method}`;

    if (!isTrustedAppOrigin(origin) && !this.isGranted(origin, id)) {
      throw new BridgeDeniedError(origin, id);
    }

    const plugin = this.plugins.get(domain);
    if (!plugin) throw new UnknownBridgeDomainError(domain);

    const handler: BridgeHandler | undefined = plugin.methods[method];
    if (!handler) throw new BridgeMethodNotFoundError(id);

    const ctx: BridgeSenderContext = { origin, sender: options.sender };
    return handler(payload, ctx);
  }

  private isGranted(origin: string, id: string): boolean {
    const granted = this.rules.get(origin) ?? [];
    const [domain] = id.split('.');
    return granted.includes(id) || granted.includes(`${domain}.*`) || granted.includes('*');
  }
}
