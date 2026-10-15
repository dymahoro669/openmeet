import type { Module, ModuleContext } from '@openmeet/kernel';

const TOOLBAR = 'contributes:app.toolbar';

export function createModule(): Module {
  return {
    moduleType: () => 'page',
    processName: () => 'main',
    init(ctx: ModuleContext): void {
      // Contribute into the app toolbar extension point (docs 03 §4 shape).
      ctx.extensions.contribute(
        TOOLBAR,
        [
          {
            extension: 'quick_actions:extension:app.toolbar.share',
            platform: ['desktop'],
          },
        ],
        ctx.manifest.name,
      );
      ctx.log('quick_actions contributed to', TOOLBAR);
    },
  };
}
