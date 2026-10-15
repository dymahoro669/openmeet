/**
 * Application event bus — the substrate for `activation_events` (docs 03 §5)
 * and module-scene triggers. Original design; WeMeet's exact implementation
 * was not reconstructed.
 */
export type EventHandler = (payload: unknown) => void | Promise<void>;

export class EventBus {
  private readonly handlers = new Map<string, Set<EventHandler>>();

  /** Subscribe; returns an unsubscribe function. */
  on(event: string, handler: EventHandler): () => void {
    const set = this.handlers.get(event) ?? new Set<EventHandler>();
    set.add(handler);
    this.handlers.set(event, set);
    return () => set.delete(handler);
  }

  /** Synchronous notify — handlers may still return promises (unobserved). */
  emit(event: string, payload?: unknown): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const handler of [...set]) handler(payload);
  }

  /** Await every handler in registration order; a throwing handler is
   *  rethrown after the remaining handlers ran. */
  async emitAsync(event: string, payload?: unknown): Promise<void> {
    const set = this.handlers.get(event);
    if (!set) return;
    let firstError: unknown;
    for (const handler of [...set]) {
      try {
        await handler(payload);
      } catch (e) {
        firstError ??= e;
      }
    }
    if (firstError !== undefined) throw firstError;
  }

  listenerCount(event: string): number {
    return this.handlers.get(event)?.size ?? 0;
  }
}
