import { describe, expect, it, vi } from 'vitest';
import {
  ActivationEngine,
  DuplicateModuleError,
  EventBus,
  triggersOf,
  type ModuleManifest,
} from '../src/index';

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

function makeEngine(overrides: Partial<ModuleManifest>[] = []) {
  const bus = new EventBus();
  const loaded: string[] = [];
  const engine = new ActivationEngine(bus, async (mod) => {
    loaded.push(mod.manifest.name);
  });
  return { bus, loaded, engine };
}

describe('triggersOf', () => {
  it('normalizes string and object entries', () => {
    const m = manifest({
      activation_events: ['a:x', { event: 'b:y' }],
    });
    expect(triggersOf(m)).toEqual(['a:x', 'b:y']);
  });

  it('filters object entries by platform', () => {
    const m = manifest({
      activation_events: [
        'a:x',
        { event: 'mobile:only', platform: ['mobile'] },
      ],
    });
    expect(triggersOf(m, 'desktop')).toEqual(['a:x']);
    expect(triggersOf(m, 'mobile')).toEqual(['a:x', 'mobile:only']);
  });
});

describe('ActivationEngine', () => {
  it('loads eager modules on activateEager and imports nothing before', () => {
    const { engine, loaded } = makeEngine();
    engine.add({ manifest: manifest({ name: 'eager1' }), dir: '/e1' });
    expect(loaded).toEqual([]); // import not yet happened
    return engine.activateEager().then((failures) => {
      expect(failures).toEqual([]);
      expect(loaded).toEqual(['eager1']);
      expect(engine.isLoaded('eager1')).toBe(true);
    });
  });

  it('does not load lazy modules until their trigger fires', async () => {
    const { bus, engine, loaded } = makeEngine();
    engine.add({
      manifest: manifest({
        name: 'lazy1',
        activation_events: ['scene:home_tab_init'],
      }),
      dir: '/l1',
    });
    await bus.emitAsync('scene:other');
    expect(loaded).toEqual([]);
    expect(engine.pending()).toEqual(['lazy1']);

    await bus.emitAsync('scene:home_tab_init');
    expect(loaded).toEqual(['lazy1']);
    expect(engine.pending()).toEqual([]);
  });

  it('activates only once even with multiple triggers', async () => {
    const { bus, engine, loaded } = makeEngine();
    engine.add({
      manifest: manifest({
        name: 'multi',
        activation_events: ['evt:a', 'evt:b'],
      }),
      dir: '/m',
    });
    await bus.emitAsync('evt:a');
    await bus.emitAsync('evt:b');
    expect(loaded).toEqual(['multi']);
  });

  it('treats auto_load as eager even with triggers declared', async () => {
    const { engine, loaded } = makeEngine();
    engine.add({
      manifest: manifest({
        name: 'forced',
        auto_load: 2,
        activation_events: ['evt:x'],
      }),
      dir: '/f',
    });
    await engine.activateEager();
    expect(loaded).toEqual(['forced']);
  });

  it('skips platform-filtered triggers', async () => {
    const { bus, engine, loaded } = makeEngine();
    const mobileOnly = new ActivationEngine(bus, async (mod) => {
      loaded.push(mod.manifest.name);
    }, { platform: 'desktop' });
    mobileOnly.add({
      manifest: manifest({
        name: 'mobile-mod',
        activation_events: [{ event: 'mobile:init', platform: ['mobile'] }],
      }),
      dir: '/mm',
    });
    await bus.emitAsync('mobile:init');
    expect(loaded).toEqual([]);
    expect(mobileOnly.pending()).toEqual(['mobile-mod']);
  });

  it('reports load failures per module without failing the batch', async () => {
    const bus = new EventBus();
    const engine = new ActivationEngine(bus, async (mod) => {
      if (mod.manifest.name === 'bad') throw new Error('kaboom');
    });
    engine.add({ manifest: manifest({ name: 'bad' }), dir: '/b' });
    engine.add({ manifest: manifest({ name: 'good' }), dir: '/g' });
    const failures = await engine.activateEager();
    expect(failures).toHaveLength(1);
    expect(failures[0]?.name).toBe('bad');
    expect(engine.isLoaded('good')).toBe(true);
    expect(engine.isLoaded('bad')).toBe(false);
  });

  it('activateNow force-loads a pending lazy module (idempotent)', async () => {
    const { engine, loaded } = makeEngine();
    engine.add({
      manifest: manifest({
        name: 'lazy2',
        activation_events: ['evt:x'],
      }),
      dir: '/l2',
    });
    await expect(engine.activateNow('lazy2')).resolves.toBe(true);
    await expect(engine.activateNow('lazy2')).resolves.toBe(true);
    expect(loaded).toEqual(['lazy2']);
  });

  it('dispose() unsubscribes triggers', async () => {
    const { bus, engine, loaded } = makeEngine();
    engine.add({
      manifest: manifest({ name: 'lazy3', activation_events: ['evt:x'] }),
      dir: '/l3',
    });
    engine.dispose();
    await bus.emitAsync('evt:x');
    expect(loaded).toEqual([]);
  });

  it('rejects duplicate module names', () => {
    const { engine } = makeEngine();
    engine.add({ manifest: manifest({ name: 'dup' }), dir: '/d' });
    expect(() =>
      engine.add({ manifest: manifest({ name: 'dup' }), dir: '/d2' }),
    ).toThrow(DuplicateModuleError);
  });

  it('trigger() awaits activations it causes', async () => {
    const { engine, loaded } = makeEngine();
    engine.add({
      manifest: manifest({ name: 'lazy4', activation_events: ['evt:x'] }),
      dir: '/l4',
    });
    await engine.trigger('evt:x');
    expect(loaded).toEqual(['lazy4']);
  });
});
