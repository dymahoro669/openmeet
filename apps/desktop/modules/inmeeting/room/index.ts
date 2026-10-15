import type { Module, ModuleContext } from '@openmeet/kernel';

const BOTTOM_BAR = 'contributes:inmeeting.bottombar';

export function createModule(): Module {
  return {
    moduleType: () => 'page',
    processName: () => 'main',
    init(ctx: ModuleContext): void {
      // WeMeet loads in-meeting modules on the in-meeting scene (docs 03 §5).
      ctx.extensions.contribute(
        BOTTOM_BAR,
        [
          {
            extension: 'room:extension:inmeeting.bottombar.controls',
            platform: ['desktop'],
          },
        ],
        ctx.manifest.name,
      );
      ctx.log('room module initialized, contributed to', BOTTOM_BAR);
    },
  };
}
