import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { RpcConnection } from '@openmeet/kernel';
import { SignalServer, signalRpc } from './signal/server';

/**
 * Service-host child entry. Runs inside an Electron utilityProcess as plain
 * Node (no Electron imports) and serves `services.json` entries over a
 * named pipe. WeMeet analogue: a `--module` child process hosting services
 * from `services.config.json` (docs 06 §1-§2).
 *
 * NOTE: this file must never import the `electron` module.
 */

function argOf(name: string): string | undefined {
  const flag = `--${name}`;
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const hostName = argOf('host');
const pipeName = argOf('pipe');

if (!hostName || !pipeName) {
  console.error('[service-host] --host <name> --pipe <name> are required');
  process.exit(2);
}

type Handler = (payload: unknown) => unknown | Promise<unknown>;

function launchExplorer(target: string): { ok: true } {
  if (/[\r\n"]/.test(target)) throw new Error('target contains forbidden characters');
  const child = spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' });
  child.unref();
  return { ok: true };
}

/** Service handlers keyed `<service>.<method>`. */
const handlers: Record<string, Handler> = {
  'system_open.openHome': () => launchExplorer(os.homedir()),
  'system_open.openPath': (payload) => {
    const p = (payload as { path?: unknown } | undefined)?.path;
    if (typeof p !== 'string' || p.trim() === '') {
      throw new Error('payload.path must be a non-empty string');
    }
    if (!fs.existsSync(p)) throw new Error(`path does not exist: ${p}`);
    return launchExplorer(p);
  },
  'system_open.openExternal': (payload) => {
    const raw = (payload as { url?: unknown } | undefined)?.url;
    if (typeof raw !== 'string') throw new Error('payload.url must be a string');
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error('payload.url is not a valid URL');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new Error('only http/https URLs are allowed');
    }
    return launchExplorer(url.toString());
  },
};

function handlerFor(method: string): Handler | undefined {
  return handlers[method];
}

/**
 * The `signal` host additionally runs the meeting signalling + mini-SFU
 * server (docs 09 §9: IM-group signalling + XCast-channel media relay).
 */
async function startSignalHost(): Promise<void> {
  const server = new SignalServer({
    log: (msg, ...rest) => console.log(msg, ...rest),
  });
  const { port, shared } = await server.start();
  Object.assign(handlers, signalRpc(server));
  console.log(
    `[service-host] signal server on :${port}${shared ? ' (shared with another instance)' : ''} endpoints=${server.endpoints().join(',')}`,
  );
}

const boot = hostName === 'signal' ? startSignalHost() : Promise.resolve();

const socket = net.connect(pipeName);

socket.on('connect', () => {
  const connection = new RpcConnection(socket);
  connection.setRequestHandler(async (method, payload) => {
    const handler = handlerFor(method);
    if (!handler) throw new Error(`unknown service method: ${method}`);
    return handler(payload);
  });
  connection.onClose(() => process.exit(0));
  void boot.then(() => {
    console.log(`[service-host] host=${hostName} connected on ${pipeName}`);
  });
});

socket.on('error', (e) => {
  console.error(`[service-host] pipe error: ${String(e)}`);
  process.exit(1);
});
