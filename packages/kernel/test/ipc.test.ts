import { Duplex, PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  createFrameDecoder,
  encodeFrame,
  FrameError,
  RpcConnection,
} from '../src/index';

function duplexPair(): [Duplex, Duplex] {
  // Two independent one-way streams composed into socket-like duplexes.
  // (Piping two PassThroughs into each other would echo every write back
  // to its sender — an infinite loop.)
  const aToB = new PassThrough();
  const bToA = new PassThrough();
  const a = Duplex.from({ writable: aToB, readable: bToA });
  const b = Duplex.from({ writable: bToA, readable: aToB });
  return [a, b];
}

describe('frame codec', () => {
  it('round-trips values', () => {
    const decoder = createFrameDecoder();
    const frames = [encodeFrame({ a: 1 }), encodeFrame('x'), encodeFrame(null)];
    const all = Buffer.concat(frames);
    const decoded = decoder.push(all);
    expect(decoded).toEqual([{ a: 1 }, 'x', null]);
  });

  it('reassembles frames split across arbitrary chunk boundaries', () => {
    const decoder = createFrameDecoder();
    const all = Buffer.concat([
      encodeFrame({ n: 1 }),
      encodeFrame({ n: 2 }),
      encodeFrame({ n: 3 }),
    ]);
    const out: unknown[] = [];
    for (let i = 0; i < all.length; i += 3) {
      out.push(...decoder.push(all.subarray(i, i + 3)));
    }
    expect(out).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
  });

  it('rejects oversized frames instead of buffering them', () => {
    const decoder = createFrameDecoder();
    const head = Buffer.alloc(4);
    head.writeUInt32LE(64 * 1024 * 1024, 0);
    expect(() => decoder.push(head)).toThrow(FrameError);
  });
});

describe('RpcConnection', () => {
  it('serves requests across a duplex pair', async () => {
    const [clientSide, serverSide] = duplexPair();
    const server = new RpcConnection(serverSide);
    server.setRequestHandler(async (method, payload) => {
      if (method === 'echo') return payload;
      throw new Error(`unknown: ${method}`);
    });

    const client = new RpcConnection(clientSide);
    await expect(client.request('echo', { x: 1 })).resolves.toEqual({ x: 1 });
    await expect(client.request('nope')).rejects.toThrow('unknown: nope');
  });

  it('handles concurrent interleaved requests', async () => {
    const [clientSide, serverSide] = duplexPair();
    const server = new RpcConnection(serverSide);
    server.setRequestHandler(async (method, payload) => {
      if (method === 'slow') {
        const n = (payload as { n: number }).n;
        await new Promise((r) => setTimeout(r, n));
      }
      return method;
    });
    const client = new RpcConnection(clientSide);

    const results = await Promise.all([
      client.request('slow', { n: 30 }),
      client.request('fast'),
      client.request('slow', { n: 10 }),
    ]);
    expect(results).toEqual(['slow', 'fast', 'slow']);
  });

  it('times out requests', async () => {
    const [clientSide, serverSide] = duplexPair();
    const server = new RpcConnection(serverSide); // no handler → never replies
    server.setRequestHandler(() => new Promise(() => undefined));
    const client = new RpcConnection(clientSide, { requestTimeoutMs: 50 });
    await expect(client.request('hang')).rejects.toThrow('rpc timeout');
  });

  it('rejects in-flight requests when the connection drops', async () => {
    const [clientSide, serverSide] = duplexPair();
    const server = new RpcConnection(serverSide);
    server.setRequestHandler(() => new Promise(() => undefined));
    const client = new RpcConnection(clientSide);
    const pendingRequest = client.request('forever');
    serverSide.destroy();
    clientSide.destroy();
    await expect(pendingRequest).rejects.toThrow('connection closed');
  });

  it('fires onClose when the remote side ends', async () => {
    const [clientSide, serverSide] = duplexPair();
    const client = new RpcConnection(clientSide);
    const onClosed = vi.fn();
    client.onClose(onClosed);
    serverSide.end();
    await vi.waitFor(() => expect(onClosed).toHaveBeenCalled());
  });
});
