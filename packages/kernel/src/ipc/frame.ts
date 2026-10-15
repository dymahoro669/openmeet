import { Buffer } from 'node:buffer';

/**
 * Length-prefixed JSON framing for stream transports. WeMeet's
 * `ipc_message_impl` exposes the same primitive vocabulary
 * (Encode/Decode/body_len — docs 06 §3.2); this is our own implementation.
 */

const MAX_FRAME_BYTES = 32 * 1024 * 1024;

export class FrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrameError';
  }
}

export function encodeFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), 'utf-8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

export interface FrameDecoder {
  /** Feed a chunk; returns every complete message it completed. */
  push(chunk: Buffer): unknown[];
}

export function createFrameDecoder(): FrameDecoder {
  let buffer = Buffer.alloc(0);

  return {
    push(chunk: Buffer): unknown[] {
      buffer = Buffer.concat([buffer, chunk]);
      const out: unknown[] = [];

      while (buffer.length >= 4) {
        const len = buffer.readUInt32LE(0);
        if (len > MAX_FRAME_BYTES) {
          throw new FrameError(`frame too large: ${len}`);
        }
        if (buffer.length < 4 + len) break;

        const body = buffer.subarray(4, 4 + len);
        buffer = buffer.subarray(4 + len);
        out.push(JSON.parse(body.toString('utf-8')));
      }
      return out;
    },
  };
}
