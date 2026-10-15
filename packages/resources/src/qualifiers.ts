/**
 * Resource qualifiers — the readable stand-in for WeMeet's Android-aapt
 * resource index (`nxres/resources.fb`, docs 04 §4) and its qualifier
 * directories (`drawable-{dpi}-v4`, `drawable-night-v8`, `drawable-en-*`).
 *
 * Selection order follows Android's own precedence: language before night
 * before density. A wrong-language string is a worse failure than a
 * wrong-theme icon, so `lang` outranks `dark`.
 */

export type Density = 'mdpi' | 'xhdpi' | 'xxhdpi';

export interface ResourceEntry {
  /** Path relative to the module's assets root. */
  path: string;
  dark?: boolean;
  /** Language tag, e.g. "en" (no region). */
  lang?: string;
  density?: Density;
}

export type ResourceIndex = Record<string, ResourceEntry[]>;

export interface ResourceEnv {
  dark: boolean;
  /** Full locale, e.g. "zh-CN". */
  lang: string;
  density: Density;
}

export class ResourceNotFoundError extends Error {
  constructor(public readonly resourceName: string) {
    super(`resource not found: ${resourceName}`);
    this.name = 'ResourceNotFoundError';
  }
}

const DISQUALIFIED = -1;

/**
 * Score an entry against the environment. A qualifier that *mismatches*
 * disqualifies the candidate outright (Android's rule — docs 04 §4), rather
 * than merely scoring it lower; among the survivors:
 *
 *   language (9/7) > night (4) > density (2), unqualified entries score a
 *   small baseline so they stay usable as fallbacks.
 */
export function scoreEntry(entry: ResourceEntry, env: ResourceEnv): number {
  let score = 0;

  if (entry.lang !== undefined) {
    const envLang = env.lang.toLowerCase();
    const entryLang = entry.lang.toLowerCase();
    const base = (envLang.split('-')[0] ?? envLang).toLowerCase();
    if (entryLang === envLang) score += 9;
    else if (entryLang === base) score += 7;
    else return DISQUALIFIED;
  } else {
    score += 3;
  }

  if (entry.dark !== undefined) {
    if (entry.dark !== env.dark) return DISQUALIFIED;
    score += 4;
  } else {
    score += 1;
  }

  if (entry.density !== undefined) {
    if (entry.density !== env.density) return DISQUALIFIED;
    score += 2;
  }

  return score;
}

export function resolveResource(
  index: ResourceIndex,
  name: string,
  env: ResourceEnv,
): ResourceEntry {
  const entries = index[name];
  if (!entries || entries.length === 0) throw new ResourceNotFoundError(name);

  let best = entries[0] as ResourceEntry;
  let bestScore = scoreEntry(best, env);
  for (const entry of entries.slice(1)) {
    const score = scoreEntry(entry, env);
    if (score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }

  // Language mismatch on every candidate → the unqualified entry (or none).
  if (bestScore < 0) {
    const unqualified = entries.find((e) => e.lang === undefined && e.dark === undefined);
    if (unqualified) return unqualified;
    throw new ResourceNotFoundError(`${name} (no candidate for ${env.lang})`);
  }

  return best;
}

/** Map a device scale factor to a density bucket. */
export function densityOf(scaleFactor: number): Density {
  if (scaleFactor >= 2.5) return 'xxhdpi';
  if (scaleFactor >= 1.5) return 'xhdpi';
  return 'mdpi';
}
