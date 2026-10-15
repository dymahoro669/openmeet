import type { Module, ModuleContext } from '@openmeet/kernel';

export function createModule(): Module {
  return {
    moduleType: () => 'app',
    processName: () => 'main',
    init(ctx: ModuleContext): void {
      // built_in_apps modules contribute into app-global extension points
      // (WeMeet: `contributes:app.official_app`, docs 03 §4).
      ctx.extensions.contribute(
        'contributes:app.toolbar',
        [
          {
            extension: 'tool_box_timer:extension:app.toolbar.timer',
            platform: ['desktop'],
          },
        ],
        ctx.manifest.name,
      );
      ctx.log('tool_box_timer contributed to contributes:app.toolbar');
    },
  };
}
