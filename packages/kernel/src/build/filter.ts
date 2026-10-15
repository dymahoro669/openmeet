import type { ModuleManifest } from '../manifest/schema';

/**
 * Build-time exclusion — the `exclude_build` contract (docs 03 §6). A module
 * is dropped from the build when **any** of its conditions matches the
 * target. Note WeMeet's `exclude_build` uses capitalised human names
 * (`Windows`, `OSX`, `WeWork`, …), distinct from the `OS_*` platform
 * vocabulary used by `schemes`/`contributes`.
 */

export type BuildChannel =
  | 'Default'
  | 'WeWork'
  | 'Sdk'
  | 'PrivateSdk'
  | 'Private'
  | 'Overseas';

export type BuildPlatform = 'Windows' | 'macOS' | 'Linux' | 'Android' | 'iOS' | 'OSX';

export interface BuildTarget {
  channel?: BuildChannel | string;
  platform?: BuildPlatform | string;
}

/** Why the module is excluded, or null when it should be built. */
export function exclusionReason(
  manifest: ModuleManifest,
  target: BuildTarget,
): string | null {
  for (const condition of manifest.exclude_build ?? []) {
    const channels = condition.channel ?? [];
    if (channels.length > 0 && target.channel && channels.includes(target.channel)) {
      return `channel=${target.channel}`;
    }
    const platforms = condition.platform ?? [];
    if (platforms.length > 0 && target.platform && platforms.includes(target.platform)) {
      return `platform=${target.platform}`;
    }
  }
  return null;
}

export function isExcluded(manifest: ModuleManifest, target: BuildTarget): boolean {
  return exclusionReason(manifest, target) !== null;
}
