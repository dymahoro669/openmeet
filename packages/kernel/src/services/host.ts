import type { ServiceEntry, ServicesConfig } from './schema';

/**
 * Service host — declarative scheduling from `services.json`
 * (docs 06 §1): the config decides which host process runs a service;
 * a pluggable transport decides how to reach that host.
 */

export interface ServiceConnection {
  request(method: string, payload?: unknown): Promise<unknown>;
  close(): void;
  /** Notify the host when the connection drops (crash recovery). */
  onClose?(handler: () => void): void;
}

export interface ServiceTransport {
  /** Obtain a connection to the host process that runs `hostName`. */
  connect(hostName: string): Promise<ServiceConnection>;
  disconnect?(hostName: string): void;
}

export class UnknownServiceError extends Error {
  constructor(public readonly service: string) {
    super(`service not found: ${service}`);
    this.name = 'UnknownServiceError';
  }
}

export interface HostOptions {
  log?(message: string, ...rest: unknown[]): void;
}

export class ServiceHost {
  private readonly connections = new Map<string, ServiceConnection>();
  private readonly connecting = new Map<string, Promise<ServiceConnection>>();

  constructor(
    private readonly config: ServicesConfig,
    private readonly transport: ServiceTransport,
    private readonly options: HostOptions = {},
  ) {}

  /** The entry declaring `service`, if any. */
  entryFor(service: string): ServiceEntry | undefined {
    return this.config.find((e) => e.services.includes(service));
  }

  /** Scheduling decision: which host runs `service`. */
  hostOf(service: string): string | undefined {
    return this.entryFor(service)?.host_name;
  }

  /** All services declared for a host. */
  servicesOf(hostName: string): string[] {
    return this.config
      .filter((e) => e.host_name === hostName)
      .flatMap((e) => e.services);
  }

  /** Eagerly connect every host whose entries are `run_type: "instant"`. */
  async start(): Promise<void> {
    for (const entry of this.config) {
      if (entry.run_type === 'instant') {
        await this.ensureConnected(entry.host_name);
      }
    }
  }

  /**
   * Call a service method. The connection to the host is established lazily
   * on first use (or at `start()` for instant hosts).
   */
  async call(
    service: string,
    method: string,
    payload?: unknown,
  ): Promise<unknown> {
    const entry = this.entryFor(service);
    if (!entry) throw new UnknownServiceError(service);

    const connection = await this.ensureConnected(entry.host_name);
    return connection.request(`${service}.${method}`, payload);
  }

  isConnected(hostName: string): boolean {
    return this.connections.has(hostName);
  }

  async shutdown(): Promise<void> {
    for (const [host, connection] of this.connections) {
      connection.close();
      this.transport.disconnect?.(host);
    }
    this.connections.clear();
    this.connecting.clear();
  }

  /** Single-flight connect; stale connections are re-established on demand
   *  by the transport (crash recovery), since closed connections fail fast. */
  private ensureConnected(hostName: string): Promise<ServiceConnection> {
    const existing = this.connections.get(hostName);
    if (existing) return Promise.resolve(existing);

    const inFlight = this.connecting.get(hostName);
    if (inFlight) return inFlight;

    const attempt = this.transport
      .connect(hostName)
      .then((connection) => {
        this.options.log?.(
          `OnProcessCreated host=${hostName}`,
        );
        connection.onClose?.(() => {
          this.options.log?.(`OnProcessExit host=${hostName}`);
          this.connections.delete(hostName);
        });
        this.connections.set(hostName, connection);
        this.connecting.delete(hostName);
        return connection;
      })
      .catch((e) => {
        this.connecting.delete(hostName);
        throw e;
      });

    this.connecting.set(hostName, attempt);
    return attempt;
  }
}
