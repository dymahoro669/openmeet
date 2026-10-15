import { describe, expect, it, vi } from 'vitest';
import {
  BridgeDeniedError,
  BridgeMethodNotFoundError,
  BridgeRegistry,
  DEFAULT_URL_POLICY,
  isTrustedAppOrigin,
  originOf,
  UnknownBridgeDomainError,
  UnlawfulUrlError,
  UrlGuard,
} from '../src/index';

const APP = 'openmeet://app';
const GUEST = 'http://127.0.0.1:7431';

function registry(): BridgeRegistry {
  const reg = new BridgeRegistry();
  reg.register({
    domain: 'app',
    methods: {
      ping: () => 'pong',
      getInfo: () => ({ version: '0.1.0' }),
    },
  });
  reg.register({
    domain: 'device',
    methods: { platform: () => 'win32' },
  });
  reg.register({
    domain: 'navigate',
    methods: { open: () => 'navigated' },
  });
  return reg;
}

describe('BridgeRegistry allowlist', () => {
  it('lets first-party pages call anything', async () => {
    const reg = registry();
    await expect(reg.call(APP, 'app', 'getInfo')).resolves.toEqual({ version: '0.1.0' });
    await expect(reg.call(APP, 'navigate', 'open')).resolves.toBe('navigated');
  });

  it('grants a guest origin only what its allowlist lists', async () => {
    const reg = registry();
    reg.allow(GUEST, ['app.ping', 'device.platform']);
    await expect(reg.call(GUEST, 'app', 'ping')).resolves.toBe('pong');
    await expect(reg.call(GUEST, 'device', 'platform')).resolves.toBe('win32');
  });

  it('denies methods outside the allowlist', async () => {
    const reg = registry();
    reg.allow(GUEST, ['app.ping']);
    await expect(reg.call(GUEST, 'navigate', 'open')).rejects.toThrow(BridgeDeniedError);
    await expect(reg.call(GUEST, 'app', 'getInfo')).rejects.toThrow(BridgeDeniedError);
  });

  it('denies everything for an origin with no allowlist', async () => {
    const reg = registry();
    await expect(reg.call(GUEST, 'app', 'ping')).rejects.toThrow(BridgeDeniedError);
  });

  it('supports domain wildcards', async () => {
    const reg = registry();
    reg.allow(GUEST, ['device.*']);
    await expect(reg.call(GUEST, 'device', 'platform')).resolves.toBe('win32');
    await expect(reg.call(GUEST, 'app', 'ping')).rejects.toThrow(BridgeDeniedError);
  });

  it('reports unknown domains and methods separately', async () => {
    const reg = registry();
    await expect(reg.call(APP, 'ghost', 'x')).rejects.toThrow(UnknownBridgeDomainError);
    await expect(reg.call(APP, 'app', 'ghost')).rejects.toThrow(BridgeMethodNotFoundError);
  });

  it('denial happens before domain lookup (no info leak by probing)', async () => {
    const reg = registry();
    await expect(reg.call(GUEST, 'ghost', 'x')).rejects.toThrow(BridgeDeniedError);
  });

  it('revoke() removes a grant', async () => {
    const reg = registry();
    reg.allow(GUEST, ['app.ping']);
    reg.revoke(GUEST);
    await expect(reg.call(GUEST, 'app', 'ping')).rejects.toThrow(BridgeDeniedError);
  });

  it('effectiveAllowlist differs between trusted and guest origins', () => {
    const reg = registry();
    reg.allow(GUEST, ['app.ping']);
    expect(reg.effectiveAllowlist(APP)).toEqual(
      expect.arrayContaining(['app.ping', 'app.getInfo', 'device.platform', 'navigate.open']),
    );
    expect(reg.effectiveAllowlist(GUEST)).toEqual(['app.ping']);
  });

  it('passes the sender handle to handlers', async () => {
    const reg = new BridgeRegistry();
    const handler = vi.fn(() => 'ok');
    reg.register({ domain: 'app', methods: { echo: handler } });
    const sender = { id: 7 };
    await reg.call(APP, 'app', 'echo', { a: 1 }, { sender });
    expect(handler).toHaveBeenCalledWith({ a: 1 }, { origin: APP, sender });
  });
});

describe('origin policy', () => {
  it('recognizes first-party origins', () => {
    expect(isTrustedAppOrigin('openmeet://app')).toBe(true);
    expect(isTrustedAppOrigin('openmeet://app/modules/home/welcome/page.html')).toBe(true);
    expect(isTrustedAppOrigin('http://127.0.0.1:7431')).toBe(false);
    expect(isTrustedAppOrigin('https://example.com')).toBe(false);
  });

  it('extracts origins, including custom schemes reporting "null"', () => {
    expect(originOf('https://example.com/a?b=1')).toBe('https://example.com');
    expect(originOf('openmeet://app/modules/x/page.html')).toBe('openmeet://app');
    expect(originOf('not a url')).toBe('unparsable');
  });
});

describe('UrlGuard', () => {
  const guard = new UrlGuard(DEFAULT_URL_POLICY);

  it('allows the first-party scheme and allowlisted origins', () => {
    expect(guard.isAllowed('openmeet://app/modules/home/welcome/page.html')).toBe(true);
    expect(guard.isAllowed('https://example.com/')).toBe(true);
  });

  it('blocks other origins, other schemes and junk', () => {
    expect(guard.isAllowed('https://evil.test/')).toBe(false);
    expect(guard.isAllowed('file:///C:/Windows/System32')).toBe(false);
    expect(guard.isAllowed('javascript:alert(1)')).toBe(false);
    expect(guard.isAllowed('not a url')).toBe(false);
  });

  it('assertAllowed throws UnlawfulUrlError', () => {
    expect(() => guard.assertAllowed('https://evil.test/')).toThrow(UnlawfulUrlError);
    expect(() => guard.assertAllowed('https://example.com/')).not.toThrow();
  });
});
