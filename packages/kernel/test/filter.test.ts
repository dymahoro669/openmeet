import { describe, expect, it } from 'vitest';
import { exclusionReason, isExcluded, type ModuleManifest } from '../src/index';

function manifest(overrides: Partial<ModuleManifest>): ModuleManifest {
  return {
    name: 'mod',
    path: 'mod_module',
    version: '0.1.0',
    group: 'home',
    schemes: [],
    ...overrides,
  };
}

const target = { channel: 'Default', platform: 'Windows' } as const;

describe('build exclusion', () => {
  it('keeps modules without exclude_build', () => {
    expect(isExcluded(manifest({}), target)).toBe(false);
    expect(exclusionReason(manifest({}), target)).toBeNull();
  });

  it('excludes on a matching channel', () => {
    const m = manifest({ exclude_build: [{ channel: ['WeWork', 'Sdk'] }] });
    expect(isExcluded(m, { channel: 'WeWork', platform: 'Windows' })).toBe(true);
    expect(isExcluded(m, { channel: 'Default', platform: 'Windows' })).toBe(false);
  });

  it('excludes on a matching platform', () => {
    // WeMeet's inverse form: Windows-only module.
    const m = manifest({ exclude_build: [{ platform: ['Android', 'iOS', 'OSX', 'Linux'] }] });
    expect(isExcluded(m, target)).toBe(false);
    expect(isExcluded(m, { channel: 'Default', platform: 'Linux' })).toBe(true);
    expect(isExcluded(m, { channel: 'Default', platform: 'OSX' })).toBe(true);
  });

  it('excludes when any of several conditions matches', () => {
    const m = manifest({
      exclude_build: [{ channel: ['Sdk'] }, { platform: ['Linux'] }],
    });
    expect(isExcluded(m, { channel: 'Sdk', platform: 'Windows' })).toBe(true);
    expect(isExcluded(m, { channel: 'Default', platform: 'Linux' })).toBe(true);
    expect(isExcluded(m, target)).toBe(false);
  });

  it('ignores empty condition lists', () => {
    const m = manifest({ exclude_build: [{ channel: [] }, { platform: [] }] });
    expect(isExcluded(m, target)).toBe(false);
  });

  it('cannot decide when the target omits channel/platform — keeps the module', () => {
    const m = manifest({ exclude_build: [{ channel: ['Sdk'] }] });
    expect(isExcluded(m, {})).toBe(false);
    expect(isExcluded(m, { platform: 'Windows' })).toBe(false);
  });

  it('reports which condition excluded the module', () => {
    expect(
      exclusionReason(manifest({ exclude_build: [{ platform: ['Linux'] }] }), {
        channel: 'Default',
        platform: 'Linux',
      }),
    ).toBe('platform=Linux');
  });
});
