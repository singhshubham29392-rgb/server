// Pure, dependency-free room state machine for Watch Together.
// All functions mutate the room object passed in and return a result object.
// The HTTP layer wraps every call in a Realtime Database transaction, so the
// room state is authoritative and concurrent commands are serialized.

import crypto from 'node:crypto';

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CONTROL_MODES = ['everyone', 'host'];
export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];
export const PLAYBACK_ACTIONS = [
  'start',
  'play',
  'pause',
  'seek',
  'seekBy',
  'skipForward',
  'skipBackward',
  'setRate',
  'setControlMode',
];
export const SKIP_SECONDS = 10;
export const MAX_SEEK_BY_SECONDS = 120;
export const CHAT_MAX_LENGTH = 300;
export const CHAT_EMOJIS = ['👍', '❤️', '😂', '🔥', '😮', '😢', '👏'];
export const MAX_EVENTS = 60;
export const MAX_CHAT = 80;
export const MAX_ACTIVITY = 80;
export const MAX_SEEN_EVENTS = 250;
export const VOICE_SIGNAL_TYPES = ['offer', 'answer', 'ice', 'hello', 'renegotiate'];
export const MAX_VOICE_SIGNALS = 300;
export const VOICE_SDP_MAX = 20000;

export const DEFAULT_ROOM_CONFIG = {
  maxParticipants: Number(process.env.ROOM_MAX_PARTICIPANTS) || 10,
  roomTtlMs: Number(process.env.ROOM_TTL_MS) || 6 * 60 * 60 * 1000,
  emptyTtlMs: Number(process.env.ROOM_EMPTY_TTL_MS) || 30 * 60 * 1000,
  hostGraceMs: Number(process.env.ROOM_HOST_GRACE_MS) || 15000,
  offlineMs: Number(process.env.ROOM_OFFLINE_MS) || 12000,
  participantTtlMs: Number(process.env.ROOM_PARTICIPANT_TTL_MS) || 60000,
  pauseOnBufferTimeoutSec: Number(process.env.ROOM_BUFFER_TIMEOUT_SEC) || 10,
  endedRetentionMs: Number(process.env.ROOM_ENDED_RETENTION_MS) || 60 * 60 * 1000,
  voiceMaxMesh: Number(process.env.ROOM_VOICE_MAX_MESH) || 4,
  voiceStaleMs: Number(process.env.ROOM_VOICE_STALE_MS) || 20000,
  voiceSignalTtlMs: Number(process.env.ROOM_VOICE_SIGNAL_TTL_MS) || 45000,
};

export function roomConfig(overrides = {}) {
  return { ...DEFAULT_ROOM_CONFIG, ...overrides };
}

export function generateRoomCode() {
  let code = '';
  for (let i = 0; i < 8; i++) {
    code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return code;
}

export function isValidRoomCode(code) {
  const value = String(code || '').toUpperCase().trim();
  return /^[A-Z2-9]{8}$/.test(value) && [...value].every((c) => CODE_ALPHABET.includes(c));
}

export function normalizeRoomCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

export function generateEventId() {
  return crypto.randomBytes(16).toString('hex');
}

export function sanitizeDisplayName(raw, fallback = 'Viewer') {
  const cleaned = String(raw || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
  return cleaned || fallback;
}

export function sanitizeMediaId(raw) {
  const id = String(raw || '').trim();
  if (!id || id.length > 160) return '';
  if (!/^[A-Za-z0-9:_.\-]+$/.test(id)) return '';
  if (id.includes('..')) return '';
  return id;
}

export function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function clampPosition(position, durationSeconds) {
  const dur = Number(durationSeconds) || 0;
  const pos = Math.max(0, Number(position) || 0);
  if (dur > 0) return Math.min(pos, dur);
  return Math.min(pos, 24 * 60 * 60);
}

export function currentPosition(room, atServerMs) {
  const stored = Number(room.positionSeconds) || 0;
  if (room.playbackStatus !== 'playing') {
    return clampPosition(stored, room.durationSeconds);
  }
  const updated = Number(room.updatedAtServer) || atServerMs;
  const elapsed = Math.max(0, (atServerMs - updated) / 1000);
  const rate = clampNumber(room.playbackRate, 0.25, 4, 1);
  return clampPosition(stored + elapsed * rate, room.durationSeconds);
}

export function formatTimeText(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function trimObjectBySeq(map, max) {
  if (!map || typeof map !== 'object') return {};
  const keys = Object.keys(map);
  if (keys.length <= max) return map;
  keys.sort((a, b) => Number(a) - Number(b));
  for (const key of keys.slice(0, keys.length - max)) {
    delete map[key];
  }
  return map;
}

function trimSeen(map, max) {
  if (!map || typeof map !== 'object') return {};
  const keys = Object.keys(map);
  if (keys.length <= max) return map;
  keys.sort((a, b) => (Number(map[a]) || 0) - (Number(map[b]) || 0));
  for (const key of keys.slice(0, keys.length - max)) {
    delete map[key];
  }
  return map;
}

export function addActivity(room, text, now, kind = 'info') {
  const seq = (Number(room.activitySeq) || 0) + 1;
  room.activitySeq = seq;
  room.activity = trimObjectBySeq(room.activity || {}, MAX_ACTIVITY);
  room.activity[seq] = {
    seq,
    text: String(text || '').slice(0, 200),
    ts: now,
    kind,
  };
  return seq;
}

function bump(room, now, actorId) {
  room.stateVersion = (Number(room.stateVersion) || 0) + 1;
  room.updatedAtServer = now;
  room.lastActorId = actorId || room.lastActorId || '';
  return room.stateVersion;
}

function memberList(room) {
  return Object.values(room.members || {}).filter(Boolean);
}

function isOnline(member, now, config) {
  return !!member && now - (Number(member.lastSeen) || 0) <= config.offlineMs;
}

function pickNextHost(room, now, config, excludeUid = '') {
  const candidates = memberList(room).filter((m) => m.uid !== excludeUid);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const ao = isOnline(a, now, config) ? 0 : 1;
    const bo = isOnline(b, now, config) ? 0 : 1;
    if (ao !== bo) return ao - bo;
    return (Number(a.joinedAt) || 0) - (Number(b.joinedAt) || 0);
  });
  return candidates[0];
}

export function createRoomObject({
  code,
  mediaId,
  mediaTitle,
  poster = '',
  kind = 'movie',
  source = '',
  episodeUrl = '',
  episodeLabel = '',
  durationSeconds = 0,
  host,
  displayName,
  now = Date.now(),
  config = roomConfig(),
  controlMode = 'everyone',
  pauseOnBuffer = false,
}) {
  const name = sanitizeDisplayName(displayName);
  const dur = clampNumber(durationSeconds, 0, 24 * 60 * 60, 0);
  const room = {
    roomId: code,
    mediaId,
    mediaTitle: String(mediaTitle || 'Untitled').slice(0, 200),
    poster: String(poster || '').slice(0, 500),
    kind: ['movie', 'series', 'cartoon'].includes(kind) ? kind : 'movie',
    source: String(source || '').slice(0, 120),
    episodeUrl: String(episodeUrl || '').slice(0, 800),
    episodeLabel: String(episodeLabel || '').slice(0, 160),
    durationSeconds: dur,
    hostId: host.uid,
    hostName: name,
    playbackStatus: 'lobby',
    positionSeconds: 0,
    playbackRate: 1,
    updatedAtServer: now,
    stateVersion: 1,
    lastActorId: host.uid,
    controlMode: CONTROL_MODES.includes(controlMode) ? controlMode : 'everyone',
    pauseReason: '',
    locked: false,
    maxParticipants: clampNumber(config.maxParticipants, 2, 30, 10),
    pauseOnBuffer: !!pauseOnBuffer,
    bufferTimeoutSec: clampNumber(config.pauseOnBufferTimeoutSec, 3, 60, 10),
    createdAt: now,
    expiresAt: now + config.roomTtlMs,
    endedAt: 0,
    endedBy: '',
    endedReason: '',
    emptySince: 0,
    members: {
      [host.uid]: {
        uid: host.uid,
        name,
        joinedAt: now,
        lastSeen: now,
        status: 'loading',
        mediaMismatch: false,
      },
    },
    removed: {},
    eventSeq: 0,
    chatSeq: 0,
    activitySeq: 0,
    events: {},
    chat: {},
    activity: {},
    seenEvents: {},
    voiceSeq: 0,
    voice: {},
    voiceSignals: {},
    voiceMaxMesh: clampNumber(config.voiceMaxMesh, 2, 10, 4),
  };
  addActivity(room, `${name} created the room.`, now, 'join');
  return room;
}

export function sweepRoom(room, now, config = roomConfig()) {
  let changed = false;

  if (!room || room.playbackStatus === 'ended') return { room, changed };

  if (sweepVoice(room, now, config)) changed = true;

  const members = room.members || {};
  for (const uid of Object.keys(members)) {
    const member = members[uid];
    if (!member) continue;
    if (now - (Number(member.lastSeen) || 0) > config.participantTtlMs) {
      if (uid === room.hostId) {
        const next = pickNextHost(room, now, config, uid);
        if (next) {
          room.hostId = next.uid;
          room.hostName = next.name;
          addActivity(room, `${next.name} is now the host.`, now, 'host');
          bump(room, now, next.uid);
        }
      }
      delete room.members[uid];
      changed = true;
    }
  }

  const remaining = memberList(room);
  if (remaining.length === 0) {
    // Nobody is in the room: close it automatically.
    room.emptySince = room.emptySince || now;
    endRoomInternal(room, now, '', 'empty', 'The room closed because everyone left.');
    return { room, changed: true };
  }
  if (room.emptySince) {
    room.emptySince = 0;
    changed = true;
  }

  const host = room.members?.[room.hostId];
  if (!host || now - (Number(host.lastSeen) || 0) > config.hostGraceMs) {
    const next = pickNextHost(room, now, config);
    if (next) {
      room.hostId = next.uid;
      room.hostName = next.name;
      addActivity(room, `${next.name} is now the host.`, now, 'host');
      bump(room, now, next.uid);
      changed = true;
    }
  }

  return { room, changed };
}

function endRoomInternal(room, now, actorId, reason, activityText) {
  if (room.playbackStatus === 'ended') return;
  if (room.playbackStatus === 'playing') {
    room.positionSeconds = currentPosition(room, now);
  }
  room.playbackStatus = 'ended';
  room.endedAt = now;
  room.endedBy = actorId || '';
  room.endedReason = reason || 'ended';
  room.pauseReason = '';
  room.voice = {};
  room.voiceSignals = {};
  addActivity(room, activityText || 'The room ended.', now, 'end');
  bump(room, now, actorId);
}

export function ensureMember(room, uid) {
  const member = room.members?.[uid];
  if (member) return { member };
  if (room.removed?.[uid]) {
    return { error: 'You were removed from this room.', code: 'REMOVED', status: 403 };
  }
  return { error: 'You are not a member of this room.', code: 'NOT_MEMBER', status: 403 };
}

export function joinRoom(room, user, { displayName, now, config = roomConfig() }) {
  if (room.playbackStatus === 'ended') {
    return { error: 'This room has ended.', code: 'ROOM_ENDED', status: 410 };
  }
  if (room.removed?.[user.uid]) {
    return { error: 'You were removed from this room.', code: 'REMOVED', status: 403 };
  }
  const existing = room.members?.[user.uid];
  const name = sanitizeDisplayName(displayName, existing?.name || 'Viewer');
  if (existing) {
    existing.name = name;
    existing.lastSeen = now;
    return { room, joined: false };
  }
  if (room.locked) {
    return {
      error: 'This room is locked by the host.',
      code: 'ROOM_LOCKED',
      status: 423,
    };
  }
  const members = room.members || {};
  const count = Object.keys(members).length;
  const capacity = clampNumber(room.maxParticipants, 2, 30, config.maxParticipants);
  if (count >= capacity) {
    return { error: 'This room is full.', code: 'ROOM_FULL', status: 409 };
  }
  members[user.uid] = {
    uid: user.uid,
    name,
    joinedAt: now,
    lastSeen: now,
    status: 'loading',
    mediaMismatch: false,
  };
  room.members = members;
  // If the original host is no longer a member, the new joiner becomes host
  // so the room can still be started and controlled.
  if (!members[room.hostId]) {
    room.hostId = user.uid;
    room.hostName = name;
  }
  if (room.emptySince) room.emptySince = 0;
  addActivity(room, `${name} joined the room.`, now, 'join');
  bump(room, now, user.uid);
  return { room, joined: true };
}

export function leaveRoom(room, user, { now, config = roomConfig() }) {
  const member = room.members?.[user.uid];
  if (!member) return { room, left: false };
  const name = member.name || user.name || 'Viewer';
  delete room.members[user.uid];
  deleteVoiceRecord(room, user.uid);
  addActivity(room, `${name} left the room.`, now, 'leave');
  const remaining = Object.keys(room.members).length;
  if (remaining === 0) {
    // The last member left: close the room automatically so it cannot be
    // reused by a new joiner.
    room.emptySince = room.emptySince || now;
    endRoomInternal(room, now, user.uid, 'empty', 'The room closed because everyone left.');
    return { room, left: true, ended: true };
  }
  if (room.hostId === user.uid) {
    const next = pickNextHost(room, now, config);
    if (next) {
      room.hostId = next.uid;
      room.hostName = next.name;
      addActivity(room, `${next.name} is now the host.`, now, 'host');
    }
  }
  bump(room, now, user.uid);
  return { room, left: true };
}

export function touchPresence(room, uid, patch, now) {
  const member = room.members?.[uid];
  if (!member) return ensureMember(room, uid);
  member.lastSeen = now;
  if (patch && typeof patch === 'object') {
    if (patch.name != null) member.name = sanitizeDisplayName(patch.name, member.name || 'Viewer');
    if (['ready', 'loading', 'buffering'].includes(patch.status)) {
      member.status = patch.status;
    }
    const report = Number(patch.durationSeconds);
    if (Number.isFinite(report) && report > 0) {
      const dur = room.durationSeconds || 0;
      if (!dur) {
        room.durationSeconds = clampNumber(report, 0, 24 * 60 * 60, 0);
      } else {
        const diff = Math.abs(dur - report);
        const tolerance = Math.max(5, dur * 0.03);
        member.mediaMismatch = diff > tolerance;
        if (member.mediaMismatch) member.reportedDuration = report;
      }
    }
  }
  return { room, member };
}

export function applyPlaybackCommand(room, cmd, actor, now) {
  if (!room) return { error: 'Room not found.', code: 'NOT_FOUND', status: 404 };
  const membership = ensureMember(room, actor.uid);
  if (membership.error) return membership;
  if (room.playbackStatus === 'ended') {
    return { error: 'This room has ended.', code: 'ROOM_ENDED', status: 410 };
  }

  const eventId = String(cmd.eventId || '').slice(0, 80);
  if (!eventId || eventId.length < 8) {
    return { error: 'A unique eventId is required.', code: 'BAD_EVENT_ID', status: 400 };
  }
  if (room.seenEvents?.[eventId]) {
    return { room, duplicate: true, applied: false };
  }

  const action = String(cmd.action || '');
  if (!PLAYBACK_ACTIONS.includes(action)) {
    return { error: 'Unknown playback action.', code: 'BAD_ACTION', status: 400 };
  }

  const isHost = actor.uid === room.hostId;
  if (action === 'setControlMode' && !isHost) {
    return {
      error: 'Only the host can change the control mode.',
      code: 'HOST_ONLY',
      status: 403,
    };
  }
  if (action === 'start' && !isHost) {
    return { error: 'Only the host can start the watch party.', code: 'HOST_ONLY', status: 403 };
  }
  if (action === 'pause' && cmd.reason === 'buffer' && !isHost) {
    return { error: 'Only the host can pause for buffering.', code: 'HOST_ONLY', status: 403 };
  }
  if (room.controlMode === 'host' && !isHost && action !== 'setControlMode') {
    return {
      error: 'Only the host can control playback in this room.',
      code: 'HOST_ONLY',
      status: 403,
    };
  }

  const expectedVersion = Number(cmd.expectedVersion);
  const isRelativeSkip =
    action === 'skipForward' || action === 'skipBackward' || action === 'seekBy';
  if (!isRelativeSkip) {
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
      return { error: 'expectedVersion is required.', code: 'BAD_VERSION', status: 400 };
    }
    if (expectedVersion !== Number(room.stateVersion)) {
      return {
        error: 'Room state changed. Syncing to the latest state.',
        code: 'STALE_STATE',
        status: 409,
      };
    }
  }

  const name = membership.member.name || actor.name || 'Viewer';
  const beforeStatus = room.playbackStatus;
  const beforePos = currentPosition(room, now);
  let status = room.playbackStatus;
  let position = beforePos;
  let rate = clampNumber(room.playbackRate, 0.25, 4, 1);
  let pauseReason = room.pauseReason || '';
  let controlMode = room.controlMode || 'everyone';
  let activityText = '';
  let activityKind = 'playback';

  switch (action) {
    case 'start': {
      if (beforeStatus !== 'lobby' && beforeStatus !== 'paused') {
        if (beforeStatus === 'playing') {
          return { room, duplicate: false, applied: true, noOp: true };
        }
      }
      status = 'playing';
      position = beforeStatus === 'lobby' ? clampPosition(room.positionSeconds, room.durationSeconds) : beforePos;
      pauseReason = '';
      activityText = `${name} started the watch party.`;
      activityKind = 'start';
      break;
    }
    case 'play': {
      status = 'playing';
      position = beforePos;
      pauseReason = '';
      activityText = `${name} resumed playback.`;
      break;
    }
    case 'pause': {
      status = 'paused';
      position = beforePos;
      pauseReason = cmd.reason === 'buffer' ? 'buffer' : 'user';
      activityText =
        pauseReason === 'buffer'
          ? `${name} paused for everyone (someone is buffering).`
          : `${name} paused the movie.`;
      break;
    }
    case 'seek': {
      const target = clampPosition(cmd.position, room.durationSeconds);
      position = target;
      activityText = `${name} jumped to ${formatTimeText(target)}.`;
      break;
    }
    case 'skipForward':
    case 'skipBackward':
    case 'seekBy': {
      let delta;
      if (action === 'seekBy') {
        delta = Number(cmd.delta);
        if (!Number.isFinite(delta) || delta === 0) {
          return { error: 'A non-zero delta is required.', code: 'BAD_DELTA', status: 400 };
        }
        delta = Math.max(-MAX_SEEK_BY_SECONDS, Math.min(MAX_SEEK_BY_SECONDS, delta));
      } else {
        delta = action === 'skipForward' ? SKIP_SECONDS : -SKIP_SECONDS;
      }
      // Relative skips are always computed from the server's latest
      // authoritative position, never from the sender's local position.
      // The room transaction serializes commands, so concurrent skips are
      // applied in server order without overwriting each other.
      position = clampPosition(beforePos + delta, room.durationSeconds);
      const abs = Math.abs(delta);
      activityText =
        delta >= 0
          ? `${name} skipped forward ${abs} seconds.`
          : `${name} skipped back ${abs} seconds.`;
      break;
    }
    case 'setRate': {
      const nextRate = Number(cmd.rate);
      if (!PLAYBACK_RATES.includes(nextRate)) {
        return { error: 'Unsupported playback speed.', code: 'BAD_RATE', status: 400 };
      }
      rate = nextRate;
      position = beforePos;
      activityText = `${name} set the speed to ${nextRate}x.`;
      break;
    }
    case 'setControlMode': {
      const mode = String(cmd.controlMode || cmd.mode || '');
      if (!CONTROL_MODES.includes(mode)) {
        return { error: 'Invalid control mode.', code: 'BAD_MODE', status: 400 };
      }
      controlMode = mode;
      position = beforePos;
      activityText = `${name} set controls to ${mode === 'host' ? 'Host only' : 'Everyone'}.`;
      break;
    }
    default:
      return { error: 'Unknown playback action.', code: 'BAD_ACTION', status: 400 };
  }

  room.playbackStatus = status;
  room.positionSeconds = position;
  room.playbackRate = rate;
  room.pauseReason = pauseReason;
  room.controlMode = controlMode;
  room.updatedAtServer = now;
  room.seenEvents = room.seenEvents || {};
  room.seenEvents[eventId] = now;
  trimSeen(room.seenEvents, MAX_SEEN_EVENTS);

  const version = bump(room, now, actor.uid);
  const seq = (Number(room.eventSeq) || 0) + 1;
  room.eventSeq = seq;
  room.events = trimObjectBySeq(room.events || {}, MAX_EVENTS);
  const event = {
    seq,
    eventId,
    action,
    actorId: actor.uid,
    actorName: name,
    ts: now,
    stateVersion: version,
    playbackStatus: status,
    positionSeconds: position,
    playbackRate: rate,
    controlMode,
    pauseReason,
  };
  room.events[seq] = event;
  addActivity(room, activityText, now, activityKind);
  return { room, event, applied: true, duplicate: false, snapshotPosition: position };
}

export function hostUpdate(room, actor, patch, now, config = roomConfig()) {
  const membership = ensureMember(room, actor.uid);
  if (membership.error) return membership;
  if (room.playbackStatus === 'ended') {
    return { error: 'This room has ended.', code: 'ROOM_ENDED', status: 410 };
  }
  if (actor.uid !== room.hostId) {
    return { error: 'Only the host can do that.', code: 'HOST_ONLY', status: 403 };
  }
  const actorName = membership.member.name || actor.name || 'Host';
  let changed = false;

  if (patch.locked != null) {
    const next = !!patch.locked;
    if (room.locked !== next) {
      room.locked = next;
      addActivity(
        room,
        next ? `${actorName} locked the room.` : `${actorName} unlocked the room.`,
        now,
        'host'
      );
      changed = true;
    }
  }
  if (patch.pauseOnBuffer != null) {
    const next = !!patch.pauseOnBuffer;
    if (room.pauseOnBuffer !== next) {
      room.pauseOnBuffer = next;
      addActivity(
        room,
        next
          ? `${actorName} enabled pause when someone buffers.`
          : `${actorName} disabled pause when someone buffers.`,
        now,
        'host'
      );
      changed = true;
    }
  }
  if (patch.bufferTimeoutSec != null) {
    const next = Math.round(clampNumber(patch.bufferTimeoutSec, 3, 60, room.bufferTimeoutSec || 10));
    if (room.bufferTimeoutSec !== next) {
      room.bufferTimeoutSec = next;
      changed = true;
    }
  }
  if (patch.maxParticipants != null) {
    const next = Math.round(clampNumber(patch.maxParticipants, 2, 30, room.maxParticipants || 10));
    if (room.maxParticipants !== next) {
      room.maxParticipants = next;
      changed = true;
    }
  }
  if (changed) bump(room, now, actor.uid);
  return { room, changed };
}

export function kickMember(room, actor, targetUid, now) {
  const membership = ensureMember(room, actor.uid);
  if (membership.error) return membership;
  if (room.playbackStatus === 'ended') {
    return { error: 'This room has ended.', code: 'ROOM_ENDED', status: 410 };
  }
  if (actor.uid !== room.hostId) {
    return { error: 'Only the host can remove participants.', code: 'HOST_ONLY', status: 403 };
  }
  if (!targetUid || targetUid === actor.uid) {
    return { error: 'You cannot remove yourself.', code: 'BAD_TARGET', status: 400 };
  }
  const target = room.members?.[targetUid];
  if (!target) return { error: 'Participant not found.', code: 'NOT_FOUND', status: 404 };
  delete room.members[targetUid];
  deleteVoiceRecord(room, targetUid);
  room.removed = room.removed || {};
  room.removed[targetUid] = now;
  addActivity(room, `${membership.member.name} removed ${target.name || 'a participant'}.`, now, 'host');
  bump(room, now, actor.uid);
  return { room, removedUid: targetUid };
}

export function transferHost(room, actor, targetUid, now) {
  const membership = ensureMember(room, actor.uid);
  if (membership.error) return membership;
  if (room.playbackStatus === 'ended') {
    return { error: 'This room has ended.', code: 'ROOM_ENDED', status: 410 };
  }
  if (actor.uid !== room.hostId) {
    return { error: 'Only the host can transfer the host role.', code: 'HOST_ONLY', status: 403 };
  }
  const target = room.members?.[targetUid];
  if (!target) return { error: 'Participant not found.', code: 'NOT_FOUND', status: 404 };
  if (targetUid === actor.uid) return { room, changed: false };
  room.hostId = target.uid;
  room.hostName = target.name;
  addActivity(room, `${membership.member.name} made ${target.name} the host.`, now, 'host');
  bump(room, now, actor.uid);
  return { room, changed: true };
}

export function endRoomByHost(room, actor, now) {
  const membership = ensureMember(room, actor.uid);
  if (membership.error) return membership;
  if (room.playbackStatus === 'ended') return { room, alreadyEnded: true };
  if (actor.uid !== room.hostId) {
    return { error: 'Only the host can end the room.', code: 'HOST_ONLY', status: 403 };
  }
  endRoomInternal(
    room,
    now,
    actor.uid,
    'host',
    `${membership.member.name} ended the room.`
  );
  return { room };
}

export function sanitizeChatText(raw) {
  const text = String(raw || '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return text.slice(0, CHAT_MAX_LENGTH);
}

export function addChatMessage(room, actor, text, now, config = roomConfig()) {
  const membership = ensureMember(room, actor.uid);
  if (membership.error) return membership;
  if (room.playbackStatus === 'ended') {
    return { error: 'This room has ended.', code: 'ROOM_ENDED', status: 410 };
  }
  const clean = sanitizeChatText(text);
  if (!clean) return { error: 'Message is empty.', code: 'EMPTY_MESSAGE', status: 400 };
  const seq = (Number(room.chatSeq) || 0) + 1;
  room.chatSeq = seq;
  room.chat = trimObjectBySeq(room.chat || {}, MAX_CHAT);
  const message = {
    id: `m${seq}_${now.toString(36)}`,
    seq,
    uid: actor.uid,
    name: membership.member.name || actor.name || 'Viewer',
    text: clean,
    ts: now,
    reactions: {},
  };
  room.chat[seq] = message;
  return { room, message };
}

export function reactToMessage(room, actor, seq, emoji, now) {
  const membership = ensureMember(room, actor.uid);
  if (membership.error) return membership;
  if (room.playbackStatus === 'ended') {
    return { error: 'This room has ended.', code: 'ROOM_ENDED', status: 410 };
  }
  if (!CHAT_EMOJIS.includes(emoji)) {
    return { error: 'Unsupported reaction.', code: 'BAD_EMOJI', status: 400 };
  }
  const key = String(seq);
  const message = room.chat?.[key];
  if (!message) return { error: 'Message not found.', code: 'NOT_FOUND', status: 404 };
  message.reactions = message.reactions || {};
  const entry = message.reactions[emoji];
  const users = entry ? { ...entry } : {};
  if (users[actor.uid]) delete users[actor.uid];
  else {
    const distinct = Object.keys(users).length;
    if (distinct >= 30) return { error: 'Reaction limit reached.', code: 'LIMIT', status: 400 };
    users[actor.uid] = true;
  }
  if (Object.keys(users).length === 0) delete message.reactions[emoji];
  else message.reactions[emoji] = users;
  room.chat[key] = message;
  return { room, message };
}

export function publicChatMessage(message, uid) {
  const reactions = {};
  for (const [emoji, users] of Object.entries(message.reactions || {})) {
    if (!users || typeof users !== 'object') continue;
    const uids = Object.keys(users);
    if (uids.length === 0) continue;
    reactions[emoji] = { count: uids.length, mine: !!users[uid] };
  }
  return {
    id: message.id,
    seq: message.seq,
    uid: message.uid,
    name: message.name,
    text: message.text,
    ts: message.ts,
    reactions,
  };
}

// ---------------------------------------------------------------------------
// Voice chat (WebRTC signaling + presence). Media flows peer-to-peer or via
// the configured TURN relay; the server only stores small signaling messages.
// ---------------------------------------------------------------------------

function cleanSessionId(raw) {
  return String(raw || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
}

function removeVoiceSignalsFor(room, uid) {
  const signals = room.voiceSignals || {};
  for (const key of Object.keys(signals)) {
    const signal = signals[key];
    if (signal && (signal.from === uid || signal.to === uid)) {
      delete signals[key];
    }
  }
}

function deleteVoiceRecord(room, uid) {
  if (room.voice && room.voice[uid]) delete room.voice[uid];
  removeVoiceSignalsFor(room, uid);
}

function sweepVoice(room, now, config) {
  if (!room) return false;
  let changed = false;
  const voice = room.voice && typeof room.voice === 'object' ? room.voice : {};
  for (const uid of Object.keys(voice)) {
    const rec = voice[uid];
    if (!rec || now - (Number(rec.lastSeen) || 0) > config.voiceStaleMs) {
      delete voice[uid];
      removeVoiceSignalsFor(room, uid);
      changed = true;
    }
  }
  const signals = room.voiceSignals && typeof room.voiceSignals === 'object' ? room.voiceSignals : {};
  for (const key of Object.keys(signals)) {
    const signal = signals[key];
    if (!signal || now - (Number(signal.ts) || 0) > config.voiceSignalTtlMs) {
      delete signals[key];
      changed = true;
    }
  }
  if (Object.keys(signals).length > MAX_VOICE_SIGNALS) {
    trimObjectBySeq(signals, MAX_VOICE_SIGNALS);
    changed = true;
  }
  return changed;
}

function voiceFullError(room, config) {
  const max = clampNumber(room.voiceMaxMesh || config.voiceMaxMesh, 2, 10, 4);
  return { error: `Voice chat is full (${max} people). Movie sync still works.`, code: 'VOICE_FULL', status: 409, maxMesh: max };
}

export function voiceJoin(room, actor, patch, now, config = roomConfig()) {
  const membership = ensureMember(room, actor.uid);
  if (membership.error) return membership;
  if (room.playbackStatus === 'ended') {
    return { error: 'This room has ended.', code: 'ROOM_ENDED', status: 410 };
  }
  room.voice = room.voice && typeof room.voice === 'object' ? room.voice : {};
  room.voiceSignals = room.voiceSignals && typeof room.voiceSignals === 'object' ? room.voiceSignals : {};
  sweepVoice(room, now, config);
  const existing = room.voice[actor.uid];
  const max = clampNumber(room.voiceMaxMesh || config.voiceMaxMesh, 2, 10, 4);
  if (!existing && Object.keys(room.voice).length >= max) {
    return voiceFullError(room, config);
  }
  const forceMuted = existing?.forceMuted === true;
  const muted = patch?.muted !== false || forceMuted;
  const record = {
    uid: actor.uid,
    muted,
    hasMic: patch?.hasMic === true,
    forceMuted,
    sessionId: cleanSessionId(patch?.sessionId) || existing?.sessionId || generateEventId(),
    joinedAt: Number(existing?.joinedAt) || now,
    lastSeen: now,
  };
  room.voice[actor.uid] = record;
  return { room, voice: record };
}

export function voiceUpdate(room, actor, patch, now, config = roomConfig()) {
  const membership = ensureMember(room, actor.uid);
  if (membership.error) return membership;
  if (room.playbackStatus === 'ended') {
    return { error: 'This room has ended.', code: 'ROOM_ENDED', status: 410 };
  }
  sweepVoice(room, now, config);
  const rec = room.voice?.[actor.uid];
  if (!rec) return { error: 'You are not in voice chat.', code: 'NOT_IN_VOICE', status: 409 };
  // The host can force-mute a participant, but only the participant can
  // unmute their own mic. There is no host endpoint that sets muted=false.
  if (typeof patch?.hasMic === 'boolean') rec.hasMic = patch.hasMic;
  if (typeof patch?.muted === 'boolean') {
    rec.muted = patch.muted;
    if (patch.muted === false) rec.forceMuted = false;
  }
  const sid = cleanSessionId(patch?.sessionId);
  if (sid) rec.sessionId = sid;
  rec.lastSeen = now;
  return { room, voice: rec };
}

export function voiceLeave(room, actor, now) {
  const membership = ensureMember(room, actor.uid);
  if (membership.error) return membership;
  if (!room.voice?.[actor.uid]) return { room, left: false };
  deleteVoiceRecord(room, actor.uid);
  return { room, left: true };
}

export function addVoiceSignal(room, actor, msg, now, config = roomConfig()) {
  const membership = ensureMember(room, actor.uid);
  if (membership.error) return membership;
  if (room.playbackStatus === 'ended') {
    return { error: 'This room has ended.', code: 'ROOM_ENDED', status: 410 };
  }
  sweepVoice(room, now, config);
  const rec = room.voice?.[actor.uid];
  if (!rec) return { error: 'Join voice chat first.', code: 'NOT_IN_VOICE', status: 409 };
  const to = String(msg?.to || '').slice(0, 160);
  if (!to || to === actor.uid) {
    return { error: 'Invalid voice target.', code: 'BAD_TARGET', status: 400 };
  }
  if (!room.members?.[to] || !room.voice?.[to]) {
    return { error: 'Voice target is not in voice chat.', code: 'BAD_TARGET', status: 400 };
  }
  const type = String(msg?.type || '');
  if (!VOICE_SIGNAL_TYPES.includes(type)) {
    return { error: 'Unsupported voice signal.', code: 'BAD_SIGNAL', status: 400 };
  }
  const sessionId = cleanSessionId(msg?.sessionId);
  if (!sessionId || sessionId !== rec.sessionId) {
    return { error: 'Voice session is out of date.', code: 'STALE_SESSION', status: 409 };
  }
  let data = null;
  if (type === 'offer' || type === 'answer') {
    const sdp = String(msg?.data?.sdp ?? msg?.data ?? '');
    if (!sdp || sdp.length > VOICE_SDP_MAX) {
      return { error: 'Invalid session description.', code: 'BAD_SIGNAL', status: 400 };
    }
    data = { sdp };
  } else if (type === 'ice') {
    const c = msg?.data && typeof msg.data === 'object' ? msg.data : {};
    const candidate = String(c.candidate || '').slice(0, 1000);
    if (!candidate) {
      return { error: 'Invalid ICE candidate.', code: 'BAD_SIGNAL', status: 400 };
    }
    data = {
      candidate,
      sdpMid: c.sdpMid != null ? String(c.sdpMid).slice(0, 64) : null,
      sdpMLineIndex: Number.isFinite(Number(c.sdpMLineIndex)) ? Number(c.sdpMLineIndex) : 0,
      usernameFragment: c.usernameFragment != null ? String(c.usernameFragment).slice(0, 128) : null,
    };
  }
  const seq = (Number(room.voiceSeq) || 0) + 1;
  room.voiceSeq = seq;
  room.voiceSignals = room.voiceSignals && typeof room.voiceSignals === 'object' ? room.voiceSignals : {};
  const signal = { seq, from: actor.uid, to, type, sessionId, data, ts: now };
  room.voiceSignals[seq] = signal;
  trimObjectBySeq(room.voiceSignals, MAX_VOICE_SIGNALS);
  return { room, signal };
}

export function voiceForceMute(room, actor, targetUid, now) {
  const membership = ensureMember(room, actor.uid);
  if (membership.error) return membership;
  if (room.playbackStatus === 'ended') {
    return { error: 'This room has ended.', code: 'ROOM_ENDED', status: 410 };
  }
  if (actor.uid !== room.hostId) {
    return { error: 'Only the host can mute participants.', code: 'HOST_ONLY', status: 403 };
  }
  const rec = room.voice?.[targetUid];
  if (!rec) {
    return { error: 'Participant is not in voice chat.', code: 'NOT_IN_VOICE', status: 409 };
  }
  rec.forceMuted = true;
  rec.muted = true;
  const actorName = membership.member.name || 'Host';
  const targetName = room.members?.[targetUid]?.name || 'a participant';
  addActivity(room, `${actorName} muted ${targetName}'s mic.`, now, 'host');
  bump(room, now, actor.uid);
  return { room, voice: rec };
}

export function voicePoll(room, actor, sinceSeq, now, config = roomConfig()) {
  const membership = ensureMember(room, actor.uid);
  if (membership.error) return membership;
  if (room.playbackStatus === 'ended') {
    return { error: 'This room has ended.', code: 'ROOM_ENDED', status: 410 };
  }
  room.voice = room.voice && typeof room.voice === 'object' ? room.voice : {};
  room.voiceSignals = room.voiceSignals && typeof room.voiceSignals === 'object' ? room.voiceSignals : {};
  sweepVoice(room, now, config);
  const me = room.voice[actor.uid];
  if (me) me.lastSeen = now;
  const since = Number(sinceSeq) || 0;
  const signals = Object.values(room.voiceSignals)
    .filter((s) => s && s.to === actor.uid && Number(s.seq) > since)
    .sort((a, b) => a.seq - b.seq)
    .slice(-120);
  const participants = Object.values(room.voice).map((r) => ({
    uid: r.uid,
    muted: !!r.muted,
    hasMic: !!r.hasMic,
    forceMuted: !!r.forceMuted,
    sessionId: r.sessionId || '',
    joinedAt: Number(r.joinedAt) || 0,
  }));
  return {
    room,
    payload: {
      serverNow: now,
      cursor: Number(room.voiceSeq) || 0,
      participants,
      signals,
      maxMesh: clampNumber(room.voiceMaxMesh || config.voiceMaxMesh, 2, 10, 4),
    },
  };
}

export function buildRoomView(room, uid, now, config = roomConfig()) {
  const members = memberList(room).map((m) => {
    const online = isOnline(m, now, config);
    return {
      uid: m.uid,
      name: m.name,
      isHost: m.uid === room.hostId,
      online,
      status: online ? m.status || 'loading' : 'disconnected',
      lastSeen: Number(m.lastSeen) || 0,
      joinedAt: Number(m.joinedAt) || 0,
      mediaMismatch: !!m.mediaMismatch,
    };
  });
  members.sort((a, b) => {
    if (a.isHost !== b.isHost) return a.isHost ? -1 : 1;
    return a.joinedAt - b.joinedAt;
  });

  const me = room.members?.[uid];
  const currentPos = currentPosition(room, now);
  return {
    serverNow: now,
    room: {
      roomId: room.roomId,
      mediaId: room.mediaId,
      mediaTitle: room.mediaTitle || 'Untitled',
      poster: room.poster || '',
      kind: room.kind || 'movie',
      source: room.source || '',
      episodeUrl: room.episodeUrl || '',
      episodeLabel: room.episodeLabel || '',
      durationSeconds: Number(room.durationSeconds) || 0,
      hostId: room.hostId,
      hostName: room.hostName || '',
      playbackStatus: room.playbackStatus,
      positionSeconds: Number(room.positionSeconds) || 0,
      playbackRate: clampNumber(room.playbackRate, 0.25, 4, 1),
      updatedAtServer: Number(room.updatedAtServer) || now,
      serverUpdatedAt: Number(room.updatedAtServer) || now,
      stateVersion: Number(room.stateVersion) || 1,
      lastActorId: room.lastActorId || '',
      controlMode: room.controlMode || 'everyone',
      pauseReason: room.pauseReason || '',
      locked: !!room.locked,
      maxParticipants: Number(room.maxParticipants) || config.maxParticipants,
      pauseOnBuffer: !!room.pauseOnBuffer,
      bufferTimeoutSec: Number(room.bufferTimeoutSec) || config.pauseOnBufferTimeoutSec,
      createdAt: Number(room.createdAt) || 0,
      expiresAt: Number(room.expiresAt) || 0,
      endedAt: Number(room.endedAt) || 0,
      endedBy: room.endedBy || '',
      endedReason: room.endedReason || '',
      currentPositionSeconds: currentPos,
      eventSeq: Number(room.eventSeq) || 0,
      chatSeq: Number(room.chatSeq) || 0,
      activitySeq: Number(room.activitySeq) || 0,
    },
    participants: members,
    you: {
      uid,
      name: me?.name || '',
      isHost: !!me && me.uid === room.hostId,
      mediaMismatch: !!me?.mediaMismatch,
    },
  };
}

export function buildRoomPayload(
  room,
  uid,
  now,
  { eventSince = null, chatSince = null, activitySince = null, config = roomConfig() } = {}
) {
  const view = buildRoomView(room, uid, now, config);
  const events = [];
  for (const event of Object.values(room.events || {})) {
    if (!event) continue;
    if (eventSince == null || Number(event.seq) > Number(eventSince)) {
      events.push(event);
    }
  }
  events.sort((a, b) => a.seq - b.seq);

  const chat = [];
  for (const msg of Object.values(room.chat || {})) {
    if (!msg) continue;
    if (chatSince == null || Number(msg.seq) > Number(chatSince)) {
      chat.push(publicChatMessage(msg, uid));
    }
  }
  chat.sort((a, b) => a.seq - b.seq);

  const activity = [];
  for (const item of Object.values(room.activity || {})) {
    if (!item) continue;
    if (activitySince == null || Number(item.seq) > Number(activitySince)) {
      activity.push(item);
    }
  }
  activity.sort((a, b) => a.seq - b.seq);

  return {
    ...view,
    events,
    chat,
    activity,
    eventCursor: Number(room.eventSeq) || 0,
    chatCursor: Number(room.chatSeq) || 0,
    activityCursor: Number(room.activitySeq) || 0,
  };
}

export function roomIsExpiredForCleanup(room, now, config = roomConfig()) {
  if (!room) return true;
  if (room.playbackStatus === 'ended') {
    return now - (Number(room.endedAt) || Number(room.updatedAtServer) || 0) > config.endedRetentionMs;
  }
  // An open room with no members left over from older data is also cleaned up.
  if (memberList(room).length === 0) {
    const since = Number(room.emptySince) || Number(room.updatedAtServer) || 0;
    if (!since || now - since > config.emptyTtlMs) return true;
  }
  return false;
}
