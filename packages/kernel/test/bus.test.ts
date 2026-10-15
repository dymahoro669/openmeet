import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../src/index';

describe('EventBus', () => {
  it('delivers to all subscribers in registration order', () => {
    const bus = new EventBus();
    const seen: string[] = [];
    bus.on('e', () => seen.push('a'));
    bus.on('e', () => seen.push('b'));
    bus.emit('e');
    expect(seen).toEqual(['a', 'b']);
  });

  it('unsubscribes', () => {
    const bus = new EventBus();
    const fn = vi.fn();
    const off = bus.on('e', fn);
    off();
    bus.emit('e');
    expect(fn).not.toHaveBeenCalled();
    expect(bus.listenerCount('e')).toBe(0);
  });

  it('emitAsync awaits async handlers sequentially', async () => {
    const bus = new EventBus();
    const seen: string[] = [];
    bus.on('e', async () => {
      await new Promise((r) => setTimeout(r, 20));
      seen.push('slow');
    });
    bus.on('e', () => {
      seen.push('fast');
    });
    await bus.emitAsync('e');
    expect(seen).toEqual(['slow', 'fast']);
  });

  it('emitAsync runs remaining handlers then rethrows the first error', async () => {
    const bus = new EventBus();
    const seen: string[] = [];
    bus.on('e', () => {
      throw new Error('boom');
    });
    bus.on('e', () => {
      seen.push('after');
    });
    await expect(bus.emitAsync('e')).rejects.toThrow('boom');
    expect(seen).toEqual(['after']);
  });

  it('subscribers added during delivery are not called for the current emit', () => {
    const bus = new EventBus();
    const late = vi.fn();
    bus.on('e', () => bus.on('e', late));
    bus.emit('e');
    expect(late).not.toHaveBeenCalled();
    bus.emit('e');
    expect(late).toHaveBeenCalledTimes(1);
  });
});
