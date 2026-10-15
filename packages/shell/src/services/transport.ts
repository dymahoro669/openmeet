import net from 'node:net';
import path from 'node:path';
import { utilityProcess, type UtilityProcess } from 'electron';
import {
  RpcConnection,
  type ServiceConnection,
  type ServiceTransport,
} from '@openmeet/kernel';

/**
 * Transport that runs a service host in an Electron `utilityProcess`
 * (WeMeet analogue: `CreateWMProcess` child with `--module` — docs 06 §2)
 * and talks to it over a Windows named pipe (WeMeet analogue:
 * `\\.\pipe\<name>` with framed messages — docs 06 §3).
 */
export interface TransportOptions {
  /** Compiled service-host entry (plain Node, no Electron imports). */
  entryScript: string;
  log(message: string, ...rest: unknown[]): void;
}

export class UtilityProcessTransport implements ServiceTransport {
  private readonly children = new Map<
    string,
    {
      proc: UtilityProcess;
      connection: RpcConnection;
      server: net.Server;
      pid: number | undefined;
    }
  >();

  constructor(private readonly options: TransportOptions) {}

  async connect(hostName: string): Promise<ServiceConnection> {
    const existing = this.children.get(hostName);
    if (existing) return existing.connection;

    const pipeName = `\\\\.\\pipe\\openmeet-svc-${hostName}-${process.pid}-${Date.now()}`;
    const server = await listenPipe(pipeName);

    // WeMeet analogue: "--module <name>" child arguments (docs 06 §2.1).
    //
    // stdio is piped rather than inherited: a packaged Windows GUI binary has
    // no console handle, and the host's diagnostics are useless if they die
    // with the child. Everything is forwarded into the main-process log.
    const proc = utilityProcess.fork(
      this.options.entryScript,
      ['--host', hostName, '--pipe', pipeName],
      { stdio: 'pipe' },
    );
    proc.stdout?.on('data', (d: Buffer | string) =>
      this.options.log(`[${hostName}:out]`, String(d).trimEnd()),
    );
    proc.stderr?.on('data', (d: Buffer | string) =>
      this.options.log(`[${hostName}:err]`, String(d).trimEnd()),
    );
    this.options.log(
      `OnProcessCreated host=${hostName} pid=${proc.pid} pipe=${pipeName}`,
    );

    const connection = await new Promise<RpcConnection>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`service host ${hostName} did not connect in time`)),
        // A packaged app pays the asar de-compression cost for the whole
        // service dependency closure (werift + its crypto/media tree) before
        // the host can even connect; 10s is marginal there.
        30_000,
      );
      server.once('connection', (socket) => {
        clearTimeout(timer);
        resolve(new RpcConnection(socket));
      });
      proc.on('exit', (code) => {
        clearTimeout(timer);
        this.children.delete(hostName);
        server.close();
        // WeMeet analogue: "OnProcessExit, pid:" (docs 06 §2.1).
        this.options.log(`OnProcessExit host=${hostName} pid=${proc.pid} code=${code}`);
        reject(new Error(`service host ${hostName} exited (code ${code})`));
      });
    });

    connection.onClose(() => {
      this.children.delete(hostName);
      server.close();
      proc.kill();
    });

    this.children.set(hostName, { proc, connection, server, pid: proc.pid });
    return connection;
  }

  disconnect(hostName: string): void {
    const child = this.children.get(hostName);
    if (!child) return;
    this.children.delete(hostName);
    child.connection.close();
    child.server.close();
    child.proc.kill();
  }

  /** PID of a running host process, for diagnostics. */
  pidOf(hostName: string): number | undefined {
    return this.children.get(hostName)?.pid;
  }
}

function listenPipe(pipeName: string): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(pipeName, () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}

/** Default entry path relative to the shell package root. */
export function defaultEntryScript(): string {
  return path.join(__dirname, '..', 'service-host.js');
}
