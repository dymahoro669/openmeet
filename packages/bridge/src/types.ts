/**
 * Bridge contract — the TypeScript analogue of WeMeet's
 * `com.wemeet.jsbridge.<domain>` namespaces plus its JS API allowlist
 * (`CheckJsApi` / `jsapi_check_service` — docs 05 §3.2, §3.7).
 *
 * This package is deliberately free of any Electron import so the policy
 * layer can be unit-tested; the host injects platform capabilities.
 */

export interface BridgeSenderContext {
  /** Page origin the call came from. */
  origin: string;
  /** Opaque host handle (e.g. Electron WebContents). Cast by the host. */
  sender?: unknown;
}

export type BridgeHandler = (
  payload: unknown,
  ctx: BridgeSenderContext,
) => unknown | Promise<unknown>;

export interface BridgePlugin {
  /** Namespace, e.g. "app" → `com.wemeet.jsbridge.app`. */
  domain: string;
  methods: Record<string, BridgeHandler>;
}

export class BridgeDeniedError extends Error {
  constructor(
    public readonly origin: string,
    public readonly id: string,
  ) {
    super(`bridge denied: ${origin} may not call ${id}`);
    this.name = 'BridgeDeniedError';
  }
}

export class UnknownBridgeDomainError extends Error {
  constructor(public readonly domain: string) {
    super(`unknown bridge domain: ${domain}`);
    this.name = 'UnknownBridgeDomainError';
  }
}

export class BridgeMethodNotFoundError extends Error {
  constructor(public readonly id: string) {
    super(`bridge method not found: ${id}`);
    this.name = 'BridgeMethodNotFoundError';
  }
}
