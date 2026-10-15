import type { Duplex } from 'node:stream';
import { createFrameDecoder, encodeFrame } from './frame';

/**
 * Minimal request/response RPC over any duplex stream (named pipe, socket,
 * or an in-memory duplex pair for tests). The WeMeet analogue is the framed
 * pipe protocol in `wemeet_base.dll` (docs 06 §3).
 */

export interface RpcRequest {
  id: number;
  method: string;
  payload?: unknown;
}

export type RpcResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string };

type Pending = {
  resolve: (value: unknown) => void;
  reject: (e: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
};

export interface RpcOptions {
  /** Per-request timeout; individual requests may override. */
  requestTimeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

export class RpcConnection {
  private readonly decoder = createFrameDecoder();
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private closed = false;
  private closeHandler?: () => void;
  private requestHandler?: (
    method: string,
    payload: unknown,
  ) => Promise<unknown>;

  constructor(
    private readonly socket: Duplex,
    private readonly options: RpcOptions = {},
  ) {
    socket.on('data', (chunk: Buffer) => {
      let messages: unknown[];
      try {
        messages = this.decoder.push(chunk);
      } catch (e) {
        this.failAll(e);
        this.socket.destroy();
        return;
      }
      for (const message of messages) this.onMessage(message);
    });

    const onGone = (): void => {
      this.failAll(new Error('connection closed'));
      if (!this.closed) {
        this.closed = true;
        this.closeHandler?.();
      }
    };
    // 'end' covers duplex wrappers whose readable side ends without a
    // socket-style 'close' (e.g. stream.Duplex.from compositions).
    socket.on('close', onGone);
    socket.on('end', onGone);
    socket.on('error', onGone);
  }

  /** Handle incoming requests from the remote side. */
  setRequestHandler(
    handler: (method: string, payload: unknown) => Promise<unknown>,
  ): void {
    this.requestHandler = handler;
  }

  onClose(handler: () => void): void {
    this.closeHandler = handler;
  }

  request(
    method: string,
    payload?: unknown,
    timeoutMs?: number,
  ): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new Error('connection closed'));
    }
    const id = this.nextId++;
    const timeout = timeoutMs ?? this.options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`rpc timeout after ${timeout}ms: ${method}`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ id, method, payload } satisfies RpcRequest);
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new Error('connection closed by peer (local close)'));
    this.socket.end();
  }

  private onMessage(raw: unknown): void {
    const message = raw as Partial<RpcRequest & RpcResponse>;
    if (typeof message !== 'object' || message === null) return;

    if (typeof message.method === 'string') {
      void this.handleRequest(message as RpcRequest);
      return;
    }
    if (typeof message.id === 'number' && 'ok' in message) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      const response = message as RpcResponse;
      if (response.ok) pending.resolve(response.result);
      else pending.reject(new Error(response.error));
    }
  }

  private async handleRequest(request: RpcRequest): Promise<void> {
    const handler = this.requestHandler;
    if (!handler) {
      this.send({
        id: request.id,
        ok: false,
        error: `no handler for ${request.method}`,
      } satisfies RpcResponse);
      return;
    }
    try {
      const result = await handler(request.method, request.payload);
      this.send({ id: request.id, ok: true, result } satisfies RpcResponse);
    } catch (e) {
      this.send({
        id: request.id,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      } satisfies RpcResponse);
    }
  }

  private send(value: unknown): void {
    if (this.closed) return;
    this.socket.write(encodeFrame(value));
  }

  private failAll(error: unknown): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
