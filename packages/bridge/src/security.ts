/** Origin + URL policy (WeMeet analogue: `CheckLawfulScheme`, URL allowlist
 *  regexes and `SchemeAllowList` — docs 03 §3, 05 §3.7). */

/** First-party pages are served from this origin by the app protocol. */
export const APP_ORIGIN_PREFIX = 'openmeet://app';

export function isTrustedAppOrigin(origin: string): boolean {
  return origin === APP_ORIGIN_PREFIX || origin.startsWith(`${APP_ORIGIN_PREFIX}/`);
}

/** Best-effort origin extraction; custom schemes may report "null". */
export function originOf(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.origin && parsed.origin !== 'null') return parsed.origin;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return 'unparsable';
  }
}

export class UnlawfulUrlError extends Error {
  constructor(public readonly url: string) {
    super(`navigation blocked by url policy: ${url}`);
    this.name = 'UnlawfulUrlError';
  }
}

export interface UrlPolicy {
  /** Origins a page may navigate to. */
  allowedOrigins: string[];
  /** Schemes a page may navigate to. */
  allowedSchemes: string[];
}

export const DEFAULT_URL_POLICY: UrlPolicy = {
  // First-party pages plus an example of an allowlisted remote origin.
  allowedOrigins: ['openmeet://app', 'https://example.com'],
  allowedSchemes: ['openmeet:', 'http:', 'https:'],
};

export class UrlGuard {
  constructor(private readonly policy: UrlPolicy = DEFAULT_URL_POLICY) {}

  isAllowed(url: string): boolean {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (!this.policy.allowedSchemes.includes(parsed.protocol)) return false;
    const origin = `${parsed.protocol}//${parsed.host}`;
    return this.policy.allowedOrigins.some(
      (allowed) => origin === allowed || origin.startsWith(`${allowed}/`),
    );
  }

  assertAllowed(url: string): void {
    if (!this.isAllowed(url)) throw new UnlawfulUrlError(url);
  }
}
