import { describe, expect, it } from 'vitest';
import { validateManifest } from '../src/index';

const valid = {
  name: 'settings',
  path: 'settings_module',
  version: '0.1.0',
  group: 'home',
  description: '设置',
  dependencies: { runtime: '0.1.0' },
  schemes: [
    { name: 'openmeet://page/settings', exported: true },
    { name: 'openmeet://page/settings/dark', platform: ['desktop'] },
  ],
  contributes: {
    'contributes:app.toolbar': [
      { extension: 'settings:extension:app.toolbar.item', platform: ['desktop'] },
    ],
  },
  activation_events: ['launch_scene:home', { event: 'chat:init' }],
  exclude_build: [{ channel: ['sdk'] }, { platform: ['linux'] }],
  auto_load: 2,
};

describe('validateManifest', () => {
  it('accepts a full valid manifest', () => {
    const r = validateManifest(valid);
    expect(r.ok).toBe(true);
  });

  it('rejects a path that is not <name>_module', () => {
    const r = validateManifest({ ...valid, path: 'settings' });
    expect(r.ok).toBe(false);
  });

  it('rejects a scheme without a name', () => {
    const m = { ...valid, schemes: [{ exported: true }] };
    const r = validateManifest(m);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.path.startsWith('schemes'))).toBe(true);
    }
  });

  it('rejects unknown platform vocabulary', () => {
    const m = {
      ...valid,
      schemes: [{ name: 'openmeet://page/x', platform: ['OS_DESKTOP'] }],
    };
    expect(validateManifest(m).ok).toBe(false);
  });

  it('rejects a manifest without schemes', () => {
    const { schemes: _schemes, ...rest } = valid;
    expect(validateManifest(rest).ok).toBe(false);
  });

  it('rejects extra top-level keys', () => {
    const r = validateManifest({ ...valid, not_in_contract: 1 });
    expect(r.ok).toBe(false);
  });

  it('reports issue paths for nested failures', () => {
    const m = {
      ...valid,
      activation_app_model_events: [{ model_type: 'x', event_id: [1] }],
    };
    const r = validateManifest(m);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues[0]?.path).toBe(
        'activation_app_model_events.0.model_type',
      );
    }
  });
});
