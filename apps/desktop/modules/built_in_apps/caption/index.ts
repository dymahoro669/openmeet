import type { Module, ModuleContext } from '@openmeet/kernel';

/**
 * Caption is a *declared capability* placeholder. WeMeet ships real speech
 * recognition here (docs 01 §2 lists its AI/ASR models under
 * resources/raw); this reimplementation deliberately does not attempt it —
 * the module exists to prove the `built_in_apps` group, the `commands`
 * declaration and the in-meeting scene activation all work.
 */
export function createModule(): Module {
  return {
    moduleType: () => 'app',
    processName: () => 'main',
    init(ctx: ModuleContext): void {
      ctx.log('caption module initialized (capability placeholder, no ASR)');
      ctx.events.on('caption:toggle', () => {
        ctx.log('caption:toggle received — ignored (no recognizer implemented)');
      });
    },
  };
}
