/**
 * Wire protocol between a meeting client (renderer page) and the signal host.
 *
 * Shapes deliberately mirror the reversed WeMeet stack (docs/09):
 *  - signalling  ≙ IM group model: login → joinGroup → group custom messages
 *  - media       ≙ XCast channel model: joinChannel → publish → subscribe
 *  - payloads    ≙ wemeet_pb::common naming (GroupMemberInfo, GroupMemberBizInfo,
 *                  HostStatus, MediaControl, MediaConfigAudio/Video/ShareScreen,
 *                  DeviceInfo)
 * JSON encoding only — NOT wire-compatible with any Tencent service.
 *
 * Phase 9 completed the control plane: every state change WeMeet broadcasts
 * through its group custom messages (docs/09 §7) now has an op here, and the
 * host/co-host role model that guards the privileged ones.
 *
 * Phase 10 added the business plane (docs/09 §6 step 2): `joinMeeting` decides
 * admission and hands back the MediaConfig the client must encode at, the IM
 * coordinates, an auth token and candidate endpoints — before anything joins
 * the group.
 */

/** wemeet_pb `DeviceInfo` analogue. */
export interface DeviceInfo {
  platform: string;
  app_version: string;
}

/** wemeet_pb `MediaControl` analogue — carried by group custom messages. */
export interface MediaControl {
  muted: boolean;
  camera_on: boolean;
  sharing: boolean;
}

export const DEFAULT_MEDIA_CONTROL: MediaControl = {
  muted: false,
  camera_on: false,
  sharing: false,
};

/**
 * wemeet_pb `HostStatus` analogue: the role a member holds in the meeting.
 * WeMeet exposes host / co-host, so the model has exactly those two plus the
 * default attendee state.
 */
export type MemberRole = 'host' | 'cohost' | 'participant';

/**
 * wemeet_pb `GroupMemberBizInfo` analogue — role-scoped meeting state that is
 * *not* media state. Split from `MediaControl` because WeMeet's data model
 * does: the media verbs (mute/camera/share) and the meeting verbs
 * (raise hand / pin / role) travel as separate fields of the member record.
 */
export interface MemberBizInfo {
  role: MemberRole;
  /** UpdateStreamHand / PutHandsDownNotify */
  hand_raised: boolean;
  /** UpdatePinUserInfo */
  pinned: boolean;
  /** SetUserShareAudio — plays system audio alongside a screen share */
  share_audio: boolean;
  /** OnVideoStreamPause — sender stops transmitting video to save bandwidth */
  video_paused: boolean;
}

export const DEFAULT_BIZ_INFO: MemberBizInfo = {
  role: 'participant',
  hand_raised: false,
  pinned: false,
  share_audio: false,
  video_paused: false,
};

/**
 * wemeet_pb meeting-level state a host can set once for the whole group.
 * `SetWatermarkTime` is the observed verb (docs 09 §7).
 */
export interface MeetingSetting {
  /** Seconds shown on the watermark overlay; 0 disables it. */
  watermark_time: number;
}

export const DEFAULT_MEETING_SETTING: MeetingSetting = {
  watermark_time: 0,
};

/** wemeet_pb `GroupMemberInfo` analogue: identity + cached media + biz state. */
export interface GroupMemberInfo {
  user_id: string;
  nickname: string;
  device_info: DeviceInfo;
  join_time: number;
  media_control: MediaControl;
  biz_info: MemberBizInfo;
}

/**
 * Full authoritative group snapshot handed to every client on any change.
 */
export interface GroupSnapshot {
  group_id: string;
  members: GroupMemberInfo[];
  setting: MeetingSetting;
}

// ---------------------------------------------------------------------------
// Phase 10 — the business plane (docs/09 §6 step 2)
//
// WeMeet does not go straight from login to the IM group: it issues a
// join_meeting request/response first, and the response carries the media
// parameters the client is expected to encode at, the IM coordinates, an auth
// token and the candidate endpoints. Everything the client needs to know about
// *this particular meeting* is decided by the server there, not by the client.
// ---------------------------------------------------------------------------

/** wemeet_pb `MediaConfigVideo` analogue. */
export interface MediaConfigVideo {
  width: number;
  height: number;
  frame_rate: number;
  max_bitrate: number;
}

/** wemeet_pb `MediaConfigAudio` analogue. */
export interface MediaConfigAudio {
  /** The only codec this project negotiates; weMeet's full table is UNKNOWN. */
  codec: 'opus';
  sample_rate: number;
  channels: number;
  max_bitrate: number;
}

/** wemeet_pb `MediaConfigShareScreen` analogue. */
export interface MediaConfigShareScreen {
  width: number;
  height: number;
  frame_rate: number;
  max_bitrate: number;
}

/** wemeet_pb `MediaConfig` analogue — how the client is told to encode. */
export interface MediaConfig {
  video: MediaConfigVideo;
  audio: MediaConfigAudio;
  share_screen: MediaConfigShareScreen;
}

/** wemeet_pb `ImHostAddr` analogue. */
export interface ImHostAddr {
  host: string;
  port: number;
}

/** wemeet_pb `ImUserAuthInfo` analogue. */
export interface ImUserAuthInfo {
  user_id: string;
  token: string;
}

/** wemeet_pb `ImConfig` analogue. */
export interface ImConfig {
  host_addr: ImHostAddr;
  user_auth_info: ImUserAuthInfo;
}

/**
 * Admission outcome. WeMeet proves the three-way decision exists
 * (OnWaitingRoomJoin / OnJoinMeetingFromWaitingRoomFailure); the exact policy
 * behind each branch is UNKNOWN, so ours is our own.
 */
export type AdmissionStatus = 'granted' | 'waiting_room' | 'rejected';

/** One person parked in the waiting room, awaiting the host's decision. */
export interface WaitingRoomEntry {
  user_id: string;
  nickname: string;
  requested_at: number;
}

/** What the client tells the server it is able to do. */
export interface LocalCapability {
  camera: boolean;
  microphone: boolean;
  screen_share: boolean;
}

/**
 * wemeet_pb `JoinMeetingResponseAdaptor` analogue. On `granted` the client
 * presents `media_auth_token` on `joinGroup`; on `waiting_room` it waits for an
 * `onAdmissionUpdate` and does not join the group yet.
 */
export type JoinMeetingAdaptor = {
  admission: AdmissionStatus;
  /** Only meaningful when granted. */
  group_id?: string;
  media_config?: MediaConfig;
  im_config?: ImConfig;
  /** Opaque, single-use, bound to this connection. */
  media_auth_token?: string;
  /**
   * Candidate signalling/media endpoints (docs/09 §6 `PereStageAddrData`).
   * The client does NOT race these yet — that is Phase 11 — but they are the
   * server's answer to "which host should I talk to", which used to be a
   * human-typed string.
   */
  endpoints: string[];
  reason?: string;
  waiting_room_size?: number;
};


/**
 * Group custom message payloads (docs 09 §7 — the control verbs WeMeet
 * broadcasts). Only `MediaControl` and `UpdateSelfSpeak` are client-sent;
 * the rest are named here because the server emits them as notifications.
 *
 * `UpdateSelfSpeak` is deliberately **transient**: it is not cached in the
 * snapshot, because "who is talking right now" is worthless to a late joiner.
 */
export type GroupMessageType =
  | 'MediaControl'
  | 'UpdateSelfSpeak'
  | 'NotifyAudioMute'
  | 'UpdateStreamHandRaise'
  | 'HandleChangeHost'
  | 'HandleCoHostChange'
  | 'HandleKickOutNotify'
  | 'UpdatePinUserInfo'
  | 'SetUserShareAudio'
  | 'SetWatermarkTime'
  | 'OnVideoStreamPause';

/** Client → server requests (JSON-RPC-ish: {id, op, params}). */
export type ClientOp =
  | 'login'
  | 'joinGroup'
  | 'quitGroup'
  | 'sendGroupCustomMessage'
  | 'joinChannel'
  | 'leaveChannel'
  | 'channelIce'
  | 'subscribeAnswer'
  | 'subscribeIce'
  // --- control plane (Phase 9, docs 09 §7) ---
  /** self: raise / lower hand */
  | 'setHandRaise'
  /** self: broadcast a transient speaking flag (UpdateSelfSpeak) */
  | 'setSpeaking'
  /** self: play/share system audio with a screen share */
  | 'setShareAudio'
  /** self: stop transmitting video */
  | 'setVideoPaused'
  /** host: hand the host role to another member */
  | 'changeHost'
  /** host: appoint/remove a co-host */
  | 'setCoHost'
  /** host: remove a member from the meeting */
  | 'kickOut'
  /** host or co-host: pin/unpin a member */
  | 'pinUser'
  /** host: set the watermark for everyone */
  | 'setWatermark'
  /** Phase 10 — business plane: admission + negotiated media config */
  | 'joinMeeting'
  /** host: open or close the waiting room for later joiners */
  | 'setWaitingRoom'
  /** host: read the waiting room */
  | 'getWaitingRoom'
  /** host: let a waiting member in */
  | 'admitMember'
  /** host: turn a waiting member away */
  | 'rejectMember';

/** Server → client events. */
export type ServerEvent =
  | 'onGroupMemberChange'
  | 'onGroupCustomMessage'
  | 'onSubscribeOffer'
  | 'onChannelIce'
  | 'onSubscribeIce'
  // --- control plane (Phase 9) ---
  /** authoritative snapshot after any role/state change */
  | 'onMeetingStateChange'
  /** sent to the removed member only, right before its socket is closed */
  | 'onKickOutNotify'
  /** Phase 10 — the host sees who is waiting */
  | 'onWaitingRoomChange'
  /** a waiting client learns it was let in, or turned away */
  | 'onAdmissionUpdate';

export interface WireRequest {
  id: number;
  op: ClientOp;
  params?: Record<string, unknown>;
}

export interface WireResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface WireEvent {
  event: ServerEvent;
  params: Record<string, unknown>;
}
