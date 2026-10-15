import { parseScheme, SCHEME_PREFIX } from '../index';
import type { ModuleManifest, SchemeEntry } from '../manifest/schema';

/**
 * Scheme router — WeMeet analogues (docs 03 §3):
 *   SetScheme@WeMeetApp        → register()
 *   prefix + exact matching    → prefix[] / exact Map
 *   `exported` semantics       → SchemeNotExportedError
 *   CheckLawfulScheme          → assertLawful()
 *   "Module config not found"  → RouteNotFoundError
 */
export interface NavigateCtx {
  /** Module name that initiated the navigation. */
  from: string;
}

export type RouteHandler = (
  params: URLSearchParams,
  ctx: NavigateCtx,
) => Promise<void> | void;

interface RouteOwner {
  manifest: ModuleManifest;
  entry: SchemeEntry;
  handler: RouteHandler;
}

export class RouteNotFoundError extends Error {
  constructor(public readonly route: string) {
    super(`route not found: ${route}`);
    this.name = 'RouteNotFoundError';
  }
}

export class SchemeNotExportedError extends Error {
  constructor(
    public readonly route: string,
    public readonly owner: string,
    public readonly from: string,
  ) {
    super(`scheme not exported: ${route} (owner ${owner}, from ${from})`);
    this.name = 'SchemeNotExportedError';
  }
}

export class UnlawfulUrlError extends Error {
  constructor(public readonly url: string) {
    super(`unlawful url: ${url}`);
    this.name = 'UnlawfulUrlError';
  }
}

/** Remote origins a navigation may leave the app scheme for. Empty for now. */
const REMOTE_ALLOWLIST: RegExp[] = [];

export class SchemeRouter {
  private readonly exact = new Map<string, RouteOwner>();
  private readonly prefixes: { prefix: string; owner: RouteOwner }[] = [];

  register(manifest: ModuleManifest, handler: RouteHandler): void {
    for (const entry of manifest.schemes) {
      const owner: RouteOwner = { manifest, entry, handler };
      if (entry.name.endsWith('/')) {
        this.prefixes.push({ prefix: entry.name, owner });
      } else {
        this.exact.set(entry.name, owner);
      }
    }
  }

  /** `route` is a full scheme URL, e.g. "openmeet://page/settings". */
  has(route: string): boolean {
    return this.resolve(route) !== undefined;
  }

  /** Every registered scheme, exact and prefix, sorted. */
  routes(): string[] {
    return [
      ...this.exact.keys(),
      ...this.prefixes.map((p) => p.prefix),
    ].sort();
  }

  /**
   * First matching owner, exact matches winning over prefix matches.
   * `viaPrefix` distinguishes catch-all registrations (WeMeet's root module
   * registers "wemeet://page/" this way) from exact route declarations.
   */
  resolve(route: string): { owner: RouteOwner; viaPrefix: boolean } | undefined {
    const hit = this.exact.get(route);
    if (hit) return { owner: hit, viaPrefix: false };
    const prefix = this.prefixes.find((p) => route.startsWith(p.prefix));
    if (prefix) return { owner: prefix.owner, viaPrefix: true };
    return undefined;
  }

  async navigate(rawUrl: string, ctx: NavigateCtx): Promise<void> {
    assertLawful(rawUrl);

    const parsed = parseScheme(rawUrl);
    if (parsed.route === '') {
      // The "" catch-all is representable but dispatches to nothing by
      // default; a host app can override by registering the empty scheme.
      throw new RouteNotFoundError(parsed.route);
    }

    const hit = this.resolve(SCHEME_PREFIX + parsed.route);
    if (!hit) throw new RouteNotFoundError(parsed.route);
    const { owner, viaPrefix } = hit;

    // `exported` gates exact routes only: a prefix (catch-all) registration
    // is a router-level claim on a subtree, not a callable entry point.
    if (!viaPrefix && !owner.entry.exported && owner.manifest.name !== ctx.from) {
      throw new SchemeNotExportedError(
        parsed.route,
        owner.manifest.name,
        ctx.from,
      );
    }

    await owner.handler(parsed.query, ctx);
  }
}

function assertLawful(url: string): void {
  if (url.toLowerCase().startsWith('openmeet://')) return;
  if (REMOTE_ALLOWLIST.some((re) => re.test(url))) return;
  throw new UnlawfulUrlError(url);
}
