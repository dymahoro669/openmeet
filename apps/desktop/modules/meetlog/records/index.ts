import type { Module, ModuleContext } from '@openmeet/kernel';

export function createModule(): Module {
  return {
    moduleType: () => 'page',
    processName: () => 'main',
    init(ctx: ModuleContext): void {
      ctx.log('records module initialized');
    },
  };
}
