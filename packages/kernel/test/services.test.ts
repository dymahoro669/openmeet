import { describe, expect, it, vi } from 'vitest';
import {
  ServiceHost,
  UnknownServiceError,
  validateServices,
  type ServiceConnection,
  type ServiceTransport,
} from '../src/index';

const config = [
  {
    module_name: 'utility',
    host_name: 'utility',
    run_type: 'instant' as const,
    services: ['system_open'],
  },
  {
    module_name: 'zipper',
    host_name: 'app',
    run_type: 'lazy' as const,
    services: ['zipper'],
  },
];

function fakeTransport() {
  const connections = new Map<string, ServiceConnection>();
  const requests: { method: string; payload: unknown }[] = [];
  const closedHosts: string[] = [];
  const closeListeners = new Map<string, (() => void)[]>();

  const transport: ServiceTransport & {
    drop(host: string): void;
  } = {
    connect: vi.fn(async (host: string) => {
      const connection: ServiceConnection = {
        request: async (method, payload) => {
          requests.push({ method, payload });
          return { host, method };
        },
        close: () => {
          closedHosts.push(host);
        },
        onClose: (fn) => {
          const list = closeListeners.get(host) ?? [];
          list.push(fn);
          closeListeners.set(host, list);
        },
      };
      connections.set(host, connection);
      return connection;
    }),
    disconnect: (host: string) => {
      connections.delete(host);
    },
    drop: (host: string) => {
      for (const fn of closeListeners.get(host) ?? []) fn();
      connections.delete(host);
    },
  };
  return { transport, requests, closedHosts };
}

describe('validateServices', () => {
  it('accepts a valid config', () => {
    expect(validateServices(config).ok).toBe(true);
  });

  it('rejects an empty services array', () => {
    const bad = [{ module_name: 'x', host_name: 'x', run_type: 'instant', services: [] }];
    const r = validateServices(bad);
    expect(r.ok).toBe(false);
  });

  it('rejects unknown run_type values', () => {
    const bad = [
      { module_name: 'x', host_name: 'x', run_type: 'sometimes', services: ['s'] },
    ];
    expect(validateServices(bad).ok).toBe(false);
  });

  it('rejects extra keys (strict)', () => {
    const bad = [
      { module_name: 'x', host_name: 'x', run_type: 'instant', services: ['s'], extra: 1 },
    ];
    expect(validateServices(bad).ok).toBe(false);
  });
});

describe('ServiceHost scheduling', () => {
  it('routes services to their configured host', () => {
    const { transport } = fakeTransport();
    const host = new ServiceHost(config, transport);
    expect(host.hostOf('system_open')).toBe('utility');
    expect(host.hostOf('zipper')).toBe('app');
    expect(host.hostOf('missing')).toBeUndefined();
    expect(host.servicesOf('utility')).toEqual(['system_open']);
  });

  it('connects instant hosts at start(), lazily otherwise', async () => {
    const { transport } = fakeTransport();
    const host = new ServiceHost(config, transport);
    await host.start();
    expect(transport.connect).toHaveBeenCalledTimes(1);
    expect(transport.connect).toHaveBeenCalledWith('utility');
    expect(host.isConnected('app')).toBe(false);
  });

  it('single-flights concurrent connects', async () => {
    const { transport } = fakeTransport();
    const host = new ServiceHost(config, transport);
    await Promise.all([host.call('system_open', 'a'), host.call('system_open', 'b')]);
    expect(transport.connect).toHaveBeenCalledTimes(1);
  });

  it('namespaces methods by service name', async () => {
    const { transport, requests } = fakeTransport();
    const host = new ServiceHost(config, transport);
    const result = await host.call('system_open', 'openPath', { path: 'C:/' });
    expect(result).toEqual({ host: 'utility', method: 'system_open.openPath' });
    expect(requests).toEqual([
      { method: 'system_open.openPath', payload: { path: 'C:/' } },
    ]);
  });

  it('throws UnknownServiceError for unregistered services', async () => {
    const { transport } = fakeTransport();
    const host = new ServiceHost(config, transport);
    await expect(host.call('ghost', 'x')).rejects.toThrow(UnknownServiceError);
    expect(transport.connect).not.toHaveBeenCalled();
  });

  it('reconnects after a host crash (drop → next call re-establishes)', async () => {
    const { transport } = fakeTransport();
    const host = new ServiceHost(config, transport);
    await host.start();
    expect(host.isConnected('utility')).toBe(true);

    transport.drop('utility');
    expect(host.isConnected('utility')).toBe(false);

    await host.call('system_open', 'openPath');
    expect(transport.connect).toHaveBeenCalledTimes(2);
    expect(host.isConnected('utility')).toBe(true);
  });

  it('shutdown closes every connection', async () => {
    const { transport, closedHosts } = fakeTransport();
    const host = new ServiceHost(config, transport);
    await host.start();
    await host.call('zipper', 'zip');
    await host.shutdown();
    expect(closedHosts.sort()).toEqual(['app', 'utility']);
    expect(host.isConnected('utility')).toBe(false);
  });
});
