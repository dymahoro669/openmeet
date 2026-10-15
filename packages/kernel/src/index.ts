/**
 * OpenMeet kernel — module system, scheme router, extension points.
 *
 * Architectural reference: rebuild/docs/03-module-system.md (WeMeet manifest
 * contract) and rebuild/docs/07-electron-design.md (reimplementation design).
 * This is original code; no Tencent code or resources are used.
 */

export const SCHEME = 'openmeet';
export const SCHEME_PREFIX = `${SCHEME}://`;
export const KERNEL_VERSION = '0.1.0';

export class SchemeParseError extends Error {
  constructor(
    public readonly raw: string,
    public readonly reason:
      | 'not-openmeet-scheme'
      | 'empty-route'
      | 'invalid-query',
  ) {
    super(`parse scheme failed (${reason}): ${raw}`);
    this.name = 'SchemeParseError';
  }
}

export interface ParsedScheme {
  /** Always `openmeet` for successful parses. */
  scheme: string;
  /** Area segment, e.g. `page` | `action` | `auth`. */
  area: string;
  /** Remainder after the area, e.g. `inmeeting/setting`. */
  path: string;
  /** Full route between `scheme://` and `?`, e.g. `page/inmeeting/setting`. */
  route: string;
  query: URLSearchParams;
  raw: string;
}

/**
 * Parse an `openmeet://<area>/<path>?<query>` URL.
 *
 * Deliberately manual rather than `new URL()`: WHATWG URL parsing has
 * scheme-specific quirks (special-scheme backslash tolerance, host
 * lower-casing) we do not want for a custom scheme.
 */
export function parseScheme(raw: string): ParsedScheme {
  if (!raw.startsWith(SCHEME_PREFIX)) {
    throw new SchemeParseError(raw, 'not-openmeet-scheme');
  }

  const rest = raw.slice(SCHEME_PREFIX.length);
  const qIdx = rest.indexOf('?');
  const route = qIdx === -1 ? rest : rest.slice(0, qIdx);
  const queryStr = qIdx === -1 ? '' : rest.slice(qIdx + 1);

  if (route === '') {
    // WeMeet's root manifest registers a "" catch-all scheme; keep that
    // representable, but the parsed area/path are then empty strings.
    return {
      scheme: SCHEME,
      area: '',
      path: '',
      route: '',
      query: new URLSearchParams(queryStr),
      raw,
    };
  }

  if (route.includes('#')) {
    // Fragments are not part of the routing contract (docs 03 §3).
    throw new SchemeParseError(raw, 'invalid-query');
  }

  const segments = route.split('/');
  const area = segments[0] ?? '';
  const path = segments.slice(1).join('/');

  return {
    scheme: SCHEME,
    area,
    path,
    route,
    query: new URLSearchParams(queryStr),
    raw,
  };
}

/** True when `url` is an openmeet:// URL, ignoring case of the scheme. */
export function isOpenMeetUrl(url: string): boolean {
  return url.toLowerCase().startsWith(SCHEME_PREFIX);
}

export * from './manifest/schema';
export * from './manifest/loader';
export * from './build/filter';
export * from './module/types';
export * from './module/loader';
export * from './module/activation';
export * from './events/bus';
export * from './di/points';
export * from './ipc/frame';
export * from './ipc/rpc';
export * from './services/schema';
export * from './services/host';
export * from './router/router';
