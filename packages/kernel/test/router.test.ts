import { describe, expect, it } from 'vitest';
import {
  RouteNotFoundError,
  SchemeNotExportedError,
  SchemeRouter,
  UnlawfulUrlError,
  type ModuleManifest,
} from '../src/index';

function manifest(overrides: Partial<ModuleManifest>): ModuleManifest {
  return {
    name: 'welcome',
    path: 'welcome_module',
    version: '0.1.0',
    group: 'home',
    schemes: [{ name: 'openmeet://page/welcome', exported: true }],
    ...overrides,
  };
}

describe('SchemeRouter', () => {
  it('dispatches exact matches', async () => {
    const router = new SchemeRouter();
    const seen: string[] = [];
    router.register(manifest({ name: 'welcome' }), async (params) => {
      seen.push(`welcome:${params.get('id') ?? ''}`);
    });
    await router.navigate('openmeet://page/welcome?id=7', { from: 'shell' });
    expect(seen).toEqual(['welcome:7']);
  });

  it('dispatches prefix registrations (WeMeet registers "wemeet://page/")', async () => {
    const router = new SchemeRouter();
    const seen: string[] = [];
    router.register(
      manifest({ name: 'pages', schemes: [{ name: 'openmeet://page/' }] }),
      async (_params, ctx) => seen.push(`pages:${ctx.from}`),
    );
    await router.navigate('openmeet://page/anything/deep', { from: 'shell' });
    expect(seen).toEqual(['pages:shell']);
  });

  it('prefers exact over prefix', async () => {
    const router = new SchemeRouter();
    const seen: string[] = [];
    router.register(
      manifest({ name: 'prefix-owner', schemes: [{ name: 'openmeet://page/' }] }),
      async () => seen.push('prefix'),
    );
    router.register(
      manifest({ name: 'exact-owner' }),
      async () => seen.push('exact'),
    );
    await router.navigate('openmeet://page/welcome', { from: 'shell' });
    expect(seen).toEqual(['exact']);
  });

  it('blocks non-exported schemes from other modules', async () => {
    const router = new SchemeRouter();
    router.register(
      manifest({
        name: 'private-owner',
        schemes: [{ name: 'openmeet://page/secret' }], // exported omitted → false
      }),
      async () => undefined,
    );
    await expect(
      router.navigate('openmeet://page/secret', { from: 'other-module' }),
    ).rejects.toThrow(SchemeNotExportedError);
  });

  it('allows the owner module to call its own non-exported scheme', async () => {
    const router = new SchemeRouter();
    let called = 0;
    router.register(
      manifest({
        name: 'private-owner',
        schemes: [{ name: 'openmeet://page/secret' }],
      }),
      async () => {
        called += 1;
      },
    );
    await router.navigate('openmeet://page/secret', { from: 'private-owner' });
    expect(called).toBe(1);
  });

  it('throws RouteNotFoundError for unknown routes', async () => {
    const router = new SchemeRouter();
    await expect(
      router.navigate('openmeet://page/nope', { from: 'shell' }),
    ).rejects.toThrow(RouteNotFoundError);
  });

  it('throws RouteNotFoundError for the empty catch-all', async () => {
    const router = new SchemeRouter();
    await expect(router.navigate('openmeet://', { from: 'shell' })).rejects.toThrow(
      RouteNotFoundError,
    );
  });

  it('rejects non-openmeet urls (lawful check)', async () => {
    const router = new SchemeRouter();
    await expect(
      router.navigate('https://example.com', { from: 'shell' }),
    ).rejects.toThrow(UnlawfulUrlError);
  });

  it('has() reports coverage without dispatching', () => {
    const router = new SchemeRouter();
    router.register(manifest({ name: 'welcome' }), async () => undefined);
    expect(router.has('openmeet://page/welcome')).toBe(true);
    expect(router.has('openmeet://page/other')).toBe(false);
  });
});
