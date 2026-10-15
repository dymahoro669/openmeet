import { describe, expect, it, vi } from 'vitest';
import { ExtensionPointRegistry } from '../src/index';

const TOOLBAR = 'contributes:app.toolbar';

describe('ExtensionPointRegistry', () => {
  it('stores contributions with their owning module', () => {
    const reg = new ExtensionPointRegistry();
    reg.contribute(TOOLBAR, [{ extension: 'a:extension:app.toolbar.one' }], 'a');
    reg.contribute(TOOLBAR, [{ extension: 'b:extension:app.toolbar.two' }], 'b');

    const items = reg.get(TOOLBAR);
    expect(items.map((c) => c.module)).toEqual(['a', 'b']);
    expect(reg.extensionIds(TOOLBAR)).toEqual([
      'a:extension:app.toolbar.one',
      'b:extension:app.toolbar.two',
    ]);
  });

  it('returns an empty list for unknown points', () => {
    expect(new ExtensionPointRegistry().get('nope')).toEqual([]);
  });

  it('filters contributions by host platform', () => {
    const desktop = new ExtensionPointRegistry({ platform: 'desktop' });
    desktop.contribute(
      TOOLBAR,
      [
        { extension: 'x:extension:app.toolbar.desktop', platform: ['desktop'] },
        { extension: 'x:extension:app.toolbar.mobile', platform: ['mobile'] },
        { extension: 'x:extension:app.toolbar.anywhere' },
      ],
      'x',
    );
    expect(desktop.extensionIds(TOOLBAR)).toEqual([
      'x:extension:app.toolbar.desktop',
      'x:extension:app.toolbar.anywhere',
    ]);
  });

  it('accepts `support` as a platform synonym (docs 03 §4)', () => {
    const desktop = new ExtensionPointRegistry({ platform: 'desktop' });
    desktop.contribute(
      TOOLBAR,
      [{ extension: 'x:extension:app.toolbar.inmeeting', support: ['desktop'] }],
      'x',
    );
    expect(desktop.extensionIds(TOOLBAR)).toHaveLength(1);
  });

  it('notifies declared-interest listeners on new contributions', () => {
    const reg = new ExtensionPointRegistry();
    const changed = vi.fn();
    const off = reg.onChange(TOOLBAR, changed);
    reg.contribute(TOOLBAR, [{ extension: 'a:extension:app.toolbar.one' }], 'a');
    expect(changed).toHaveBeenCalledTimes(1);
    off();
    reg.contribute(TOOLBAR, [{ extension: 'a:extension:app.toolbar.two' }], 'a');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('tracks declared ownership via declare()', () => {
    const reg = new ExtensionPointRegistry();
    reg.declare(TOOLBAR, 'home');
    expect(reg.ownerOf(TOOLBAR)).toBe('home');
    expect(reg.declaredPoints()).toEqual([TOOLBAR]);
  });

  it('drops items when nothing matches the host platform', () => {
    const desktop = new ExtensionPointRegistry({ platform: 'desktop' });
    desktop.contribute(
      TOOLBAR,
      [{ extension: 'x:extension:app.toolbar.mobile', platform: ['mobile'] }],
      'x',
    );
    expect(desktop.get(TOOLBAR)).toEqual([]);
  });
});
