import { BridgeRegistry, isTrustedAppOrigin, originOf } from '@openmeet/bridge';

export interface MeetingSessionState {
  meetingId: string | null;
  recordId: number | null;
  startedAt: number | null;
  muted: boolean;
  cameraOn: boolean;
  sharing: boolean;
  /** ws:// endpoint of the signal host chosen on the join page. */
  signalServer: string | null;
  nickname: string;
  members: { id: string; name: string; muted: boolean; camera: boolean; local: boolean }[];
}

export interface BridgeDeps {
  /** Route a scheme URL through the kernel router. */
  navigate(url: string, from: string): Promise<void>;
  /** Close the window that issued the call. */
  closeWindow(sender: unknown): void;
  /** All registered scheme routes (first-party diagnostics). */
  listRoutes(): string[];
  /** Host platform facts. */
  platform(): string;
  arch(): string;
  /** Native display/window enumeration for screen sharing. */
  displaySources(): Promise<{ id: string; name: string }[]>;
  /** Meeting-record storage (meetlog group). */
  meetingLog: {
    list(limit?: number): Promise<unknown[]>;
    insert(input: {
      meetingId: string;
      title?: string;
      startedAt: number;
      participants?: number;
    }): Promise<unknown>;
    end(id: number, endedAt: number, participants?: number): Promise<boolean>;
  };
  /** Mirror of the in-meeting session state kept by the host. */
  session(): MeetingSessionState;
  /** Apply a state patch to the host-side session mirror. */
  patchSession(patch: Partial<MeetingSessionState>): MeetingSessionState;
}

/**
 * Domain plugins — the namespaces of WeMeet's `com.wemeet.jsbridge.*`
 * (docs 05 §3.2): app/device/window/navigate plus the in-meeting
 * `meeting` and `meetlog` domains added in Phase 6.
 */
export function createBridge(deps: BridgeDeps): BridgeRegistry {
  const registry = new BridgeRegistry();

  registry.register({
    domain: 'app',
    methods: {
      ping: () => 'pong',
      getInfo: () => ({
        name: 'OpenMeet',
        version: '0.1.0',
        electron: process.versions['electron'] ?? null,
        chrome: process.versions['chrome'] ?? null,
        node: process.versions['node'],
      }),
    },
  });

  registry.register({
    domain: 'device',
    methods: {
      platform: () => deps.platform(),
      arch: () => deps.arch(),
      /** Native screen/window enumeration (main-process only). */
      getDisplaySources: () => deps.displaySources(),
    },
  });

  registry.register({
    domain: 'window',
    methods: {
      close: (_payload, ctx) => deps.closeWindow(ctx.sender),
    },
  });

  registry.register({
    domain: 'navigate',
    methods: {
      open: (payload, ctx) => {
        const url = (payload as { url?: unknown } | undefined)?.url;
        if (typeof url !== 'string' || url.length === 0) {
          throw new Error('navigate.open requires { url }');
        }
        return deps.navigate(url, `bridge:${ctx.origin}`);
      },
      list: () => deps.listRoutes(),
    },
  });

  registry.register({
    domain: 'meeting',
    methods: {
      /** Open a meeting session and write the meetlog record. */
      start: async (payload) => {
        const { meetingId, title, signalServer, nickname } = (payload ?? {}) as {
          meetingId?: unknown;
          title?: unknown;
          signalServer?: unknown;
          nickname?: unknown;
        };
        if (typeof meetingId !== 'string' || meetingId.trim() === '') {
          throw new Error('meeting.start requires { meetingId }');
        }
        const startedAt = Date.now();
        const record = (await deps.meetingLog.insert({
          meetingId,
          title: typeof title === 'string' ? title : '',
          startedAt,
          participants: 1,
        })) as { id: number };
        deps.patchSession({
          meetingId,
          recordId: record.id,
          startedAt,
          muted: false,
          cameraOn: false,
          sharing: false,
          signalServer: typeof signalServer === 'string' ? signalServer : null,
          nickname: typeof nickname === 'string' && nickname.trim() !== '' ? nickname : '我',
          members: [{ id: 'local', name: '我', muted: false, camera: false, local: true }],
        });
        return { meetingId, recordId: record.id, startedAt };
      },
      /** Close the session and finalise the meetlog record. */
      end: async (payload) => {
        const { participants } = (payload ?? {}) as { participants?: unknown };
        const session = deps.session();
        if (session.recordId === null) throw new Error('no active meeting session');
        const count = typeof participants === 'number' ? participants : session.members.length;
        await deps.meetingLog.end(session.recordId, Date.now(), count);
        deps.patchSession({ meetingId: null, recordId: null, startedAt: null });
        return { ok: true, participants: count };
      },
      /** Host-side mirror of mute/camera/share state and the member list. */
      getState: () => deps.session(),
      setState: (payload) => {
        const patch = (payload ?? {}) as Partial<{
          muted: boolean;
          cameraOn: boolean;
          sharing: boolean;
          members: MeetingSessionState['members'];
        }>;
        return deps.patchSession(patch);
      },
    },
  });

  registry.register({
    domain: 'meetlog',
    methods: {
      list: async (payload) => {
        const limit = (payload as { limit?: unknown } | undefined)?.limit;
        return deps.meetingLog.list(typeof limit === 'number' ? limit : 20);
      },
    },
  });

  return registry;
}

/** Remote-origin API grants (WeMeet analogue: per-page api allow list). */
export const REMOTE_PAGE_POLICY: { origin: string; allow: string[] }[] = [
  { origin: 'https://example.com', allow: ['app.ping'] },
];

/** Grants for the loopback guest demo page — deliberately narrow. */
export const GUEST_ALLOWLIST = ['app.ping', 'device.platform'];

export function applyRemotePolicies(
  registry: BridgeRegistry,
  guestOrigin: string,
): void {
  for (const rule of REMOTE_PAGE_POLICY) {
    registry.allow(rule.origin, rule.allow);
  }
  registry.allow(guestOrigin, GUEST_ALLOWLIST);
}

export { isTrustedAppOrigin, originOf };
