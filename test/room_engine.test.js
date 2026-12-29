import test from 'node:test';
import assert from 'node:assert/strict';
import * as Room from '../room_engine.js';

const T0 = 1_800_000_000_000;

function makeRoom(overrides = {}) {
  return Room.createRoomObject({
    code: 'ABCDEFGH',
    mediaId: 'title_1',
    mediaTitle: 'Test Movie',
    poster: 'https://example.com/p.jpg',
    durationSeconds: 600,
    host: { uid: 'host1' },
    displayName: 'Host User',
    now: T0,
    config: Room.roomConfig({ maxParticipants: 3 }),
    ...overrides,
  });
}

function join(room, uid, name, now = T0 + 1000) {
  return Room.joinRoom(
    room,
    { uid, name },
    { displayName: name, now, config: Room.roomConfig({ maxParticipants: 3 }) }
  );
}

function cmd(room, uid, action, extra = {}, now = T0 + 5000) {
  return Room.applyPlaybackCommand(
    room,
    {
      eventId: Room.generateEventId(),
      expectedVersion: room.stateVersion,
      action,
      ...extra,
    },
    { uid },
    now
  );
}

test('room codes are 8 chars from the safe alphabet and validate', () => {
  for (let i = 0; i < 50; i++) {
    const code = Room.generateRoomCode();
    assert.equal(code.length, 8);
    assert.ok(Room.isValidRoomCode(code));
  }
  assert.ok(Room.isValidRoomCode('abcdefgh'.toUpperCase()));
  assert.ok(!Room.isValidRoomCode('ABC'));
  assert.ok(!Room.isValidRoomCode('00000000'));
});

test('createRoomObject sets defaults and initial state', () => {
  const room = makeRoom();
  assert.equal(room.playbackStatus, 'lobby');
  assert.equal(room.positionSeconds, 0);
  assert.equal(room.playbackRate, 1);
  assert.equal(room.controlMode, 'everyone');
  assert.equal(room.maxParticipants, 3);
  assert.equal(room.stateVersion, 1);
  assert.equal(room.hostId, 'host1');
  assert.equal(room.members.host1.name, 'Host User');
  assert.equal(room.members.host1.status, 'loading');
  assert.ok(room.expiresAt > T0);
});

test('currentPosition advances only while playing', () => {
  const room = makeRoom();
  room.playbackStatus = 'playing';
  room.positionSeconds = 100;
  room.playbackRate = 1.5;
  room.updatedAtServer = T0;
  assert.equal(Room.currentPosition(room, T0 + 10_000), 115);
  room.playbackStatus = 'paused';
  assert.equal(Room.currentPosition(room, T0 + 60_000), 100);
});

test('start, pause and play are synchronized with versions', () => {
  const room = makeRoom();
  const started = cmd(room, 'host1', 'start', {}, T0 + 1000);
  assert.equal(started.error, undefined);
  assert.equal(started.room.playbackStatus, 'playing');
  assert.equal(started.room.stateVersion, 2);
  assert.equal(started.event.action, 'start');

  const paused = cmd(started.room, 'host1', 'pause', {}, T0 + 11_000);
  assert.equal(paused.room.playbackStatus, 'paused');
  assert.equal(paused.room.positionSeconds, 10);
  assert.equal(paused.room.pauseReason, 'user');
  assert.equal(paused.room.stateVersion, 3);

  const resumed = cmd(paused.room, 'host1', 'play', {}, T0 + 21_000);
  assert.equal(resumed.room.playbackStatus, 'playing');
  assert.equal(resumed.room.positionSeconds, 10);
  assert.equal(resumed.room.pauseReason, '');
  assert.equal(resumed.room.stateVersion, 4);
});

test('seek is clamped and skip uses the authoritative server position', () => {
  const room = makeRoom();
  cmd(room, 'host1', 'start', {}, T0);
  const unit = { room };

  const seekFar = cmd(unit.room, 'host1', 'seek', { position: 99999 }, T0 + 1000);
  assert.equal(seekFar.room.positionSeconds, 600);

  const seekNeg = cmd(seekFar.room, 'host1', 'seek', { position: -50 }, T0 + 2000);
  assert.equal(seekNeg.room.positionSeconds, 0);

  // Play 20 seconds from 0, then a stale +10 skip must still use server's 20s.
  const stale = Room.applyPlaybackCommand(
    seekNeg.room,
    {
      eventId: Room.generateEventId(),
      expectedVersion: 1, // stale on purpose
      action: 'skipForward',
    },
    { uid: 'host1' },
    T0 + 22_000
  );
  assert.equal(stale.error, undefined);
  assert.equal(stale.room.positionSeconds, 30);
  assert.equal(stale.room.playbackStatus, 'playing');

  const back = cmd(stale.room, 'host1', 'skipBackward', {}, T0 + 23_000);
  assert.equal(back.room.positionSeconds, 21);
});

test('duplicate event ids are ignored and do not bump the version', () => {
  const room = makeRoom();
  const started = cmd(room, 'host1', 'start', { eventId: 'event-12345678' }, T0);
  const version = started.room.stateVersion;
  const duplicate = Room.applyPlaybackCommand(
    started.room,
    { eventId: 'event-12345678', expectedVersion: version, action: 'pause' },
    { uid: 'host1' },
    T0 + 2000
  );
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.room.playbackStatus, 'playing');
  assert.equal(duplicate.room.stateVersion, version);
});

test('stale absolute commands are rejected; host-only mode rejects non-host', () => {
  const room = makeRoom();
  join(room, 'guest1', 'Guest User');
  cmd(room, 'host1', 'start', {}, T0 + 2000);
  const version = room.stateVersion;

  const stale = Room.applyPlaybackCommand(
    room,
    { eventId: 'event-stale-123', expectedVersion: version - 1, action: 'pause' },
    { uid: 'guest1' },
    T0 + 3000
  );
  assert.equal(stale.code, 'STALE_STATE');
  assert.equal(stale.status, 409);

  // Everyone can control by default.
  const guestPause = cmd(room, 'guest1', 'pause', {}, T0 + 4000);
  assert.equal(guestPause.room.playbackStatus, 'paused');

  // Host switches to host-only.
  const hostOnly = cmd(room, 'host1', 'setControlMode', { controlMode: 'host' }, T0 + 5000);
  assert.equal(hostOnly.room.controlMode, 'host');

  const denied = cmd(hostOnly.room, 'guest1', 'play', {}, T0 + 6000);
  assert.equal(denied.code, 'HOST_ONLY');
  assert.equal(denied.status, 403);

  const hostPlay = cmd(hostOnly.room, 'host1', 'play', {}, T0 + 6000);
  assert.equal(hostPlay.room.playbackStatus, 'playing');

  // Non-host cannot change the mode.
  const modeDenied = cmd(hostPlay.room, 'guest1', 'setControlMode', { controlMode: 'everyone' }, T0 + 7000);
  assert.equal(modeDenied.code, 'HOST_ONLY');
});

test('playback rate changes are validated and keep position continuous', () => {
  const room = makeRoom();
  cmd(room, 'host1', 'start', {}, T0);
  const bad = cmd(room, 'host1', 'setRate', { rate: 3.5 }, T0 + 5000);
  assert.equal(bad.code, 'BAD_RATE');
  const good = cmd(room, 'host1', 'setRate', { rate: 1.5 }, T0 + 5000);
  assert.equal(good.room.playbackRate, 1.5);
  assert.equal(good.room.positionSeconds, 5);
});

test('join validates locked, full, ended and removed rooms', () => {
  const room = makeRoom();
  join(room, 'guest1', 'Guest One');
  join(room, 'guest2', 'Guest Two');
  const full = join(room, 'guest3', 'Guest Three');
  assert.equal(full.code, 'ROOM_FULL');
  assert.equal(full.status, 409);

  room.locked = true;
  const locked = join(room, 'guest4', 'Guest Four');
  assert.equal(locked.code, 'ROOM_LOCKED');
  assert.equal(locked.status, 423);
  room.locked = false;

  const kick = Room.kickMember(room, { uid: 'host1' }, 'guest1', T0 + 5000);
  assert.equal(kick.error, undefined);
  const removedJoin = join(room, 'guest1', 'Guest One', T0 + 6000);
  assert.equal(removedJoin.code, 'REMOVED');

  const ended = Room.endRoomByHost(room, { uid: 'host1' }, T0 + 7000);
  assert.equal(ended.room.playbackStatus, 'ended');
  const joinEnded = join(ended.room, 'guest5', 'Guest Five', T0 + 8000);
  assert.equal(joinEnded.code, 'ROOM_ENDED');
});

test('only host can kick, transfer host, lock, end or update settings', () => {
  const room = makeRoom();
  join(room, 'guest1', 'Guest One');
  join(room, 'guest2', 'Guest Two');

  assert.equal(Room.kickMember(room, { uid: 'guest1' }, 'guest2', T0 + 3000).code, 'HOST_ONLY');
  assert.equal(Room.transferHost(room, { uid: 'guest1' }, 'guest2', T0 + 3000).code, 'HOST_ONLY');
  assert.equal(Room.endRoomByHost(room, { uid: 'guest1' }, T0 + 3000).code, 'HOST_ONLY');
  assert.equal(
    Room.hostUpdate(room, { uid: 'guest1' }, { locked: true }, T0 + 3000).code,
    'HOST_ONLY'
  );

  const transferred = Room.transferHost(room, { uid: 'host1' }, 'guest2', T0 + 4000);
  assert.equal(transferred.error, undefined);
  assert.equal(transferred.room.hostId, 'guest2');
  assert.equal(transferred.room.hostName, 'Guest Two');

  // Old host no longer has host rights.
  assert.equal(Room.endRoomByHost(transferred.room, { uid: 'host1' }, T0 + 5000).code, 'HOST_ONLY');

  const locked = Room.hostUpdate(transferred.room, { uid: 'guest2' }, { locked: true }, T0 + 6000);
  assert.equal(locked.room.locked, true);
});

test('host leaving transfers host; room closes automatically when everyone leaves', () => {
  const room = makeRoom();
  join(room, 'guest1', 'Guest One');
  join(room, 'guest2', 'Guest Two');
  const left = Room.leaveRoom(room, { uid: 'host1' }, { now: T0 + 4000 });
  assert.equal(left.room.hostId, 'guest1');
  assert.equal(left.room.members.host1, undefined);
  assert.notEqual(left.room.playbackStatus, 'ended');

  Room.leaveRoom(left.room, { uid: 'guest1' }, { now: T0 + 5000 });
  const last = Room.leaveRoom(left.room, { uid: 'guest2' }, { now: T0 + 6000 });
  assert.equal(last.ended, true);
  assert.equal(last.room.playbackStatus, 'ended');
  assert.equal(last.room.endedReason, 'empty');
  assert.equal(Object.keys(last.room.members).length, 0);
  assert.equal(last.room.voice ? Object.keys(last.room.voice).length : 0, 0);

  // An automatically closed room cannot be joined again.
  const joined = join(last.room, 'guest3', 'Guest Three', T0 + 7000);
  assert.equal(joined.code, 'ROOM_ENDED');
  assert.equal(joined.status, 410);
  const rejoined = Room.joinRoom(
    { ...last.room },
    { uid: 'guest3', name: 'Guest Three' },
    { displayName: 'Guest Three', now: T0 + 7100 }
  );
  assert.equal(rejoined.code, 'ROOM_ENDED');
});

test('sweepRoom transfers host after grace and prunes stale members without ending the room', () => {
  const config = Room.roomConfig({
    hostGraceMs: 15000,
    offlineMs: 10000,
    participantTtlMs: 60000,
    emptyTtlMs: 30000,
    roomTtlMs: 100000,
  });
  const room = makeRoom({ config });
  join(room, 'guest1', 'Guest One', T0 + 1000);
  join(room, 'guest2', 'Guest Two', T0 + 2000);
  room.members.host1.lastSeen = T0;
  room.members.guest1.lastSeen = T0 + 20000;
  room.members.guest2.lastSeen = T0 + 20000;

  const afterGrace = Room.sweepRoom(room, T0 + 20000, config);
  assert.equal(afterGrace.room.hostId, 'guest1');
  assert.ok(afterGrace.room.members.host1); // still connected until participant TTL
  assert.equal(afterGrace.changed, true);
  afterGrace.room.members.guest2.lastSeen = T0 + 80000;

  const afterTtl = Room.sweepRoom(afterGrace.room, T0 + 20000 + 70000, config);
  assert.equal(afterTtl.room.members.host1, undefined);
  assert.equal(afterTtl.room.members.guest1, undefined);
  // One member is still present, so the room stays open.
  assert.notEqual(afterTtl.room.playbackStatus, 'ended');
  assert.ok(afterTtl.room.members.guest2);

  // When the last member becomes stale, the sweep closes the room.
  const later = Room.sweepRoom(afterTtl.room, T0 + 20000 + 70000 + 80000, config);
  // guest2 lastSeen T0+80000 is now 90000ms old (> participantTtlMs 60000).
  assert.equal(later.room.playbackStatus, 'ended');
  assert.equal(later.room.endedReason, 'empty');
  assert.equal(Object.keys(later.room.members).length, 0);
});

test('stale sweep closes the room automatically when nobody is left', () => {
  const config = Room.roomConfig({
    emptyTtlMs: 30000,
    participantTtlMs: 10000,
    roomTtlMs: 1000000,
    hostGraceMs: 1000000,
    offlineMs: 5000,
  });
  const room = makeRoom({ config });
  room.members.host1.lastSeen = T0;
  const emptied = Room.sweepRoom(room, T0 + 11000, config);
  assert.equal(Object.keys(emptied.room.members).length, 0);
  assert.equal(emptied.room.playbackStatus, 'ended');
  assert.equal(emptied.room.endedReason, 'empty');
  assert.ok(emptied.room.emptySince > 0);

  const joined = Room.joinRoom(
    emptied.room,
    { uid: 'guest1', name: 'Guest One' },
    { displayName: 'Guest One', now: T0 + 12000, config }
  );
  assert.equal(joined.code, 'ROOM_ENDED');
  assert.equal(joined.status, 410);
});

test('chat validates content and reactions toggle per user', () => {
  const room = makeRoom();
  join(room, 'guest1', 'Guest One');
  const empty = Room.addChatMessage(room, { uid: 'guest1' }, '   ', T0 + 1000);
  assert.equal(empty.code, 'EMPTY_MESSAGE');
  const long = Room.addChatMessage(room, { uid: 'guest1' }, 'x'.repeat(500), T0 + 1000);
  assert.equal(long.message.text.length, Room.CHAT_MAX_LENGTH);
  assert.equal(long.message.seq, 1);

  const reacted = Room.reactToMessage(long.room, { uid: 'host1' }, 1, '🔥', T0 + 2000);
  assert.equal(reacted.message.reactions['🔥'].host1, true);
  const view = Room.publicChatMessage(reacted.message, 'host1');
  assert.deepEqual(view.reactions['🔥'], { count: 1, mine: true });
  const otherView = Room.publicChatMessage(reacted.message, 'guest1');
  assert.deepEqual(otherView.reactions['🔥'], { count: 1, mine: false });
  const toggled = Room.reactToMessage(reacted.room, { uid: 'host1' }, 1, '🔥', T0 + 3000);
  assert.equal(toggled.message.reactions['🔥'], undefined);
  const badEmoji = Room.reactToMessage(reacted.room, { uid: 'host1' }, 1, 'x', T0 + 4000);
  assert.equal(badEmoji.code, 'BAD_EMOJI');
});

test('duration mismatch marks participant without overwriting room duration', () => {
  const room = makeRoom();
  join(room, 'guest1', 'Guest One');
  Room.touchPresence(room, 'guest1', { durationSeconds: 605 }, T0 + 3000);
  assert.equal(room.members.guest1.mediaMismatch, false);
  Room.touchPresence(room, 'guest1', { durationSeconds: 900 }, T0 + 4000);
  assert.equal(room.members.guest1.mediaMismatch, true);
  assert.equal(room.durationSeconds, 600);
});

test('payload returns deltas since cursors and participant status', () => {
  const room = makeRoom();
  join(room, 'guest1', 'Guest One', T0 + 1000);
  cmd(room, 'host1', 'start', {}, T0 + 2000);
  const full = Room.buildRoomPayload(room, 'guest1', T0 + 3000, {
    eventSince: 0,
    chatSince: 0,
    activitySince: 0,
  });
  assert.equal(full.room.playbackStatus, 'playing');
  assert.equal(full.you.isHost, false);
  assert.equal(full.participants.length, 2);
  assert.equal(full.participants[0].uid, 'host1');
  assert.equal(full.participants[0].isHost, true);
  assert.equal(full.participants[0].online, true);
  assert.equal(full.events.length, 1);
  assert.ok(full.activity.length >= 2);

  const delta = Room.buildRoomPayload(room, 'guest1', T0 + 3000, {
    eventSince: full.eventCursor,
    chatSince: full.chatCursor,
    activitySince: full.activityCursor,
  });
  assert.equal(delta.events.length, 0);
  assert.equal(delta.activity.length, 0);
});

test('presence becomes disconnected after offline threshold', () => {
  const room = makeRoom();
  join(room, 'guest1', 'Guest One', T0 + 15000);
  const offline = Room.buildRoomView(room, 'host1', T0 + 20000, Room.roomConfig({ offlineMs: 10000 }));
  const host = offline.participants.find((p) => p.uid === 'host1');
  const guest = offline.participants.find((p) => p.uid === 'guest1');
  assert.equal(host.online, false);
  assert.equal(host.status, 'disconnected');
  assert.equal(guest.online, true);
});

test('voice join defaults to muted and is limited to room members', () => {
  const room = makeRoom();
  const cfg = Room.roomConfig({ maxParticipants: 3 });
  const guest = Room.joinRoom(room, { uid: 'guest1', name: 'Guest' }, { displayName: 'Guest', now: T0 + 1000, config: cfg });
  const r = guest.room;

  const joined = Room.voiceJoin(r, { uid: 'guest1' }, { sessionId: 'sess-1' }, T0 + 2000, cfg);
  assert.equal(joined.voice.muted, true);
  assert.equal(joined.voice.hasMic, false);
  assert.equal(joined.voice.sessionId, 'sess-1');
  assert.equal(Object.keys(joined.room.voice).length, 1);

  const stranger = Room.voiceJoin(joined.room, { uid: 'stranger' }, {}, T0 + 2000, cfg);
  assert.equal(stranger.code, 'NOT_MEMBER');
});

test('voice signals are scoped to room member and current session', () => {
  const room = makeRoom();
  const cfg = Room.roomConfig({ maxParticipants: 3 });
  let r = room;
  for (const [uid, name] of [['guest1', 'Guest One'], ['guest2', 'Guest Two']]) {
    const j = Room.joinRoom(r, { uid, name }, { displayName: name, now: T0 + 1000, config: cfg });
    r = j.room;
  }
  for (const [uid, sid] of [['host1', 'h1'], ['guest1', 'g1'], ['guest2', 'g2']]) {
    r = Room.voiceJoin(r, { uid }, { sessionId: sid }, T0 + 2000, cfg).room;
  }
  // host offers to guest1, guest2 must never see it
  const offer = Room.addVoiceSignal(r, { uid: 'host1' }, { to: 'guest1', type: 'offer', sessionId: 'h1', data: { sdp: 'v=0 offer' } }, T0 + 3000, cfg);
  assert.equal(offer.error, undefined);
  r = offer.room;
  const ice = Room.addVoiceSignal(r, { uid: 'host1' }, { to: 'guest1', type: 'ice', sessionId: 'h1', data: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 } }, T0 + 3100, cfg);
  r = ice.room;
  const other = Room.voicePoll(r, { uid: 'guest2' }, 0, T0 + 3200, cfg);
  assert.equal(other.payload.signals.length, 0);
  const target = Room.voicePoll(r, { uid: 'guest1' }, 0, T0 + 3200, cfg);
  assert.equal(target.payload.signals.length, 2);
  assert.equal(target.payload.signals[0].type, 'offer');
  assert.equal(target.payload.signals[1].data.candidate, 'candidate:1');
  // cursor filters old signals
  const after = Room.voicePoll(r, { uid: 'guest1' }, target.payload.cursor, T0 + 3300, cfg);
  assert.equal(after.payload.signals.length, 0);

  // stale session is rejected and never delivered
  const stale = Room.addVoiceSignal(r, { uid: 'guest1' }, { to: 'host1', type: 'answer', sessionId: 'old-session', data: { sdp: 'v=0 answer' } }, T0 + 3400, cfg);
  assert.equal(stale.code, 'STALE_SESSION');
  // target must be in voice chat and in room
  const badTarget = Room.addVoiceSignal(r, { uid: 'guest1' }, { to: 'nobody', type: 'offer', sessionId: 'g1', data: { sdp: 'v=0 x' } }, T0 + 3400, cfg);
  assert.equal(badTarget.code, 'BAD_TARGET');
  // self-target and unsupported type rejected
  const self = Room.addVoiceSignal(r, { uid: 'guest1' }, { to: 'guest1', type: 'offer', sessionId: 'g1', data: { sdp: 'v=0 x' } }, T0 + 3400, cfg);
  assert.equal(self.code, 'BAD_TARGET');
  const badType = Room.addVoiceSignal(r, { uid: 'guest1' }, { to: 'host1', type: 'recording', sessionId: 'g1', data: {} }, T0 + 3400, cfg);
  assert.equal(badType.code, 'BAD_SIGNAL');
});

test('voice force mute is host-only, one way, and clears after rejoin', () => {
  const room = makeRoom();
  const cfg = Room.roomConfig({ maxParticipants: 3 });
  let r = Room.joinRoom(room, { uid: 'guest1', name: 'Guest One' }, { displayName: 'Guest One', now: T0 + 1000, config: cfg }).room;
  r = Room.voiceJoin(r, { uid: 'host1' }, { sessionId: 'h1', muted: false, hasMic: true }, T0 + 2000, cfg).room;
  r = Room.voiceJoin(r, { uid: 'guest1' }, { sessionId: 'g1', muted: false, hasMic: true }, T0 + 2000, cfg).room;

  const notHost = Room.voiceForceMute(r, { uid: 'guest1' }, 'host1', T0 + 3000);
  assert.equal(notHost.code, 'HOST_ONLY');

  const forced = Room.voiceForceMute(r, { uid: 'host1' }, 'guest1', T0 + 3200);
  assert.equal(forced.error, undefined);
  assert.equal(forced.voice.muted, true);
  assert.equal(forced.voice.forceMuted, true);
  r = forced.room;

  // the muted participant can unmute themselves; the host has no remote unmute
  assert.equal(typeof Room.voiceHostUnmute, 'undefined');
  const unmute = Room.voiceUpdate(r, { uid: 'guest1' }, { muted: false, hasMic: true }, T0 + 3300, cfg);
  assert.equal(unmute.error, undefined);
  assert.equal(unmute.voice.muted, false);
  assert.equal(unmute.voice.forceMuted, false);
  r = unmute.room;

  // host muting again re-applies force mute
  const forcedAgain = Room.voiceForceMute(r, { uid: 'host1' }, 'guest1', T0 + 3400);
  assert.equal(forcedAgain.voice.muted, true);
  assert.equal(forcedAgain.voice.forceMuted, true);
});

test('voice capacity is capped and free when someone leaves', () => {
  const room = makeRoom();
  const cfg = Room.roomConfig({ maxParticipants: 4, voiceMaxMesh: 2 });
  const r0 = Room.createRoomObject({
    code: 'VOICE123', mediaId: 'title_1', mediaTitle: 'Test Movie', poster: '', durationSeconds: 600,
    host: { uid: 'host1' }, displayName: 'Host', now: T0, config: cfg,
  });
  let r = r0;
  for (const uid of ['guest1', 'guest2']) {
    r = Room.joinRoom(r, { uid, name: uid }, { displayName: uid, now: T0 + 1000, config: cfg }).room;
  }
  r = Room.voiceJoin(r, { uid: 'host1' }, { sessionId: 'h1' }, T0 + 2000, cfg).room;
  r = Room.voiceJoin(r, { uid: 'guest1' }, { sessionId: 'g1' }, T0 + 2000, cfg).room;
  const full = Room.voiceJoin(r, { uid: 'guest2' }, { sessionId: 'g2' }, T0 + 2100, cfg);
  assert.equal(full.code, 'VOICE_FULL');
  assert.equal(full.status, 409);
  // re-joining while already in voice is allowed
  const rejoin = Room.voiceJoin(r, { uid: 'host1' }, { sessionId: 'h2' }, T0 + 2200, cfg);
  assert.equal(rejoin.error, undefined);
  r = Room.voiceLeave(rejoin.room, { uid: 'guest1' }, T0 + 2300).room;
  const joined = Room.voiceJoin(r, { uid: 'guest2' }, { sessionId: 'g2' }, T0 + 2400, cfg);
  assert.equal(joined.error, undefined);
  assert.equal(joined.voice.muted, true);
});

test('voice records and signals are released on leave, kick, stale sweep and room end', () => {
  const room = makeRoom();
  const cfg = Room.roomConfig({ maxParticipants: 3, voiceStaleMs: 5000, voiceSignalTtlMs: 4000 });
  let r = Room.joinRoom(room, { uid: 'guest1', name: 'Guest One' }, { displayName: 'Guest One', now: T0 + 1000, config: cfg }).room;
  r = Room.voiceJoin(r, { uid: 'host1' }, { sessionId: 'h1' }, T0 + 2000, cfg).room;
  r = Room.voiceJoin(r, { uid: 'guest1' }, { sessionId: 'g1' }, T0 + 2000, cfg).room;
  r = Room.addVoiceSignal(r, { uid: 'host1' }, { to: 'guest1', type: 'offer', sessionId: 'h1', data: { sdp: 'v=0' } }, T0 + 2500, cfg).room;

  // kicked participant loses voice presence and pending signals
  r = Room.kickMember(r, { uid: 'host1', name: 'Host' }, 'guest1', T0 + 3000).room;
  assert.equal(r.voice.guest1, undefined);
  assert.equal(Object.keys(r.voiceSignals).length, 0);
  const kickedPoll = Room.voicePoll(r, { uid: 'guest1' }, 0, T0 + 3100, cfg);
  assert.equal(kickedPoll.code, 'REMOVED');

  // stale voice records are swept; a later poll refreshes the poller
  r = Room.joinRoom(r, { uid: 'guest2', name: 'Guest Two' }, { displayName: 'Guest Two', now: T0 + 3200, config: cfg }).room;
  r = Room.voiceJoin(r, { uid: 'guest2' }, { sessionId: 'g2' }, T0 + 3300, cfg).room;
  r = Room.voicePoll(r, { uid: 'guest2' }, 0, T0 + 4500, cfg).room;
  r = Room.sweepRoom(r, T0 + 8500, cfg).room;
  assert.ok(r.voice.guest2);
  assert.equal(r.voice.host1, undefined);
  r = Room.voicePoll(r, { uid: 'guest2' }, 0, T0 + 8600, cfg).room;
  r = Room.sweepRoom(r, T0 + 20000, cfg).room;
  assert.equal(r.voice.guest2, undefined);

  // room end drops all voice state
  r = Room.voiceJoin(r, { uid: 'host1' }, { sessionId: 'h2' }, T0 + 20100, cfg).room;
  r = Room.voiceJoin(r, { uid: 'guest2' }, { sessionId: 'g3' }, T0 + 20200, cfg).room;
  const ended = Room.endRoomByHost(r, { uid: 'host1' }, T0 + 20300, cfg);
  assert.equal(ended.room.playbackStatus, 'ended');
  assert.equal(Object.keys(ended.room.voice).length, 0);
  assert.equal(Object.keys(ended.room.voiceSignals).length, 0);
  const afterEnd = Room.voiceJoin(ended.room, { uid: 'guest2' }, {}, T0 + 20400, cfg);
  assert.equal(afterEnd.code, 'ROOM_ENDED');
});

test('seekBy is computed from authoritative position, preserves paused state and dedupes', () => {
  const room = makeRoom();
  join(room, 'guest1', 'Guest One');
  const cfg = Room.roomConfig({ maxParticipants: 3 });
  let r = room;
  // Start playing, move to ~T0+5000 position.
  r = Room.applyPlaybackCommand(r, { eventId: 'evt-start-0001', expectedVersion: r.stateVersion, action: 'start' }, { uid: 'host1' }, T0 + 1000).room;
  // Guest skips forward using seekBy(+10) at T0+6000 => position ~5 + 10 = 15.
  const fwd = Room.applyPlaybackCommand(r, { eventId: 'evt-seekby-0001', action: 'seekBy', delta: 10 }, { uid: 'guest1' }, T0 + 6000);
  assert.equal(fwd.error, undefined);
  assert.equal(fwd.room.playbackStatus, 'playing');
  assert.ok(Math.abs(fwd.room.positionSeconds - 15) < 0.01);
  r = fwd.room;
  // Duplicate eventId does not apply twice or bump version.
  const v = r.stateVersion;
  const dup = Room.applyPlaybackCommand(r, { eventId: 'evt-seekby-0001', action: 'seekBy', delta: 10 }, { uid: 'guest1' }, T0 + 6100);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.applied, false);
  assert.equal(dup.room.stateVersion, v);
  // Second user's concurrent-like skip is applied after the first in order.
  r = Room.applyPlaybackCommand(r, { eventId: 'evt-seekby-0002', action: 'seekBy', delta: -10 }, { uid: 'host1' }, T0 + 7000);
  assert.ok(Math.abs(r.room.positionSeconds - (15 + 1 - 10)) < 0.01);
  assert.equal(r.room.playbackStatus, 'playing');
  // Pause, then skip: target moves, state stays paused.
  r = Room.applyPlaybackCommand(r.room, { eventId: 'evt-pause-0001', expectedVersion: r.room.stateVersion, action: 'pause' }, { uid: 'host1' }, T0 + 8000).room;
  assert.equal(r.playbackStatus, 'paused');
  const pausedPos = r.positionSeconds;
  const skipped = Room.applyPlaybackCommand(r, { eventId: 'evt-seekby-0003', action: 'seekBy', delta: 10 }, { uid: 'guest1' }, T0 + 9000);
  assert.equal(skipped.room.playbackStatus, 'paused');
  assert.ok(Math.abs(skipped.room.positionSeconds - Math.min(pausedPos + 10, 600)) < 0.01);
  // Large deltas are clamped to MAX_SEEK_BY_SECONDS and to duration.
  const skippedPos = skipped.room.positionSeconds;
  const end = Room.applyPlaybackCommand(skipped.room, { eventId: 'evt-seekby-0004', action: 'seekBy', delta: 120 }, { uid: 'host1' }, T0 + 10000);
  assert.ok(Math.abs(end.room.positionSeconds - Math.min(skippedPos + Room.MAX_SEEK_BY_SECONDS, 600)) < 0.01);
  // Host-only mode rejects guest seekBy.
  const hostOnly = Room.applyPlaybackCommand(end.room, { eventId: 'evt-mode-0001', expectedVersion: end.room.stateVersion, action: 'setControlMode', controlMode: 'host' }, { uid: 'host1' }, T0 + 11000).room;
  const denied = Room.applyPlaybackCommand(hostOnly, { eventId: 'evt-seekby-0005', action: 'seekBy', delta: 10 }, { uid: 'guest1' }, T0 + 12000);
  assert.equal(denied.code, 'HOST_ONLY');
  assert.equal(denied.status, 403);
  // Non-member rejected.
  const outsider = Room.applyPlaybackCommand(hostOnly, { eventId: 'evt-seekby-0006', action: 'seekBy', delta: 10 }, { uid: 'stranger' }, T0 + 13000);
  assert.equal(outsider.code, 'NOT_MEMBER');
  // Bad delta rejected.
  const bad = Room.applyPlaybackCommand(hostOnly, { eventId: 'evt-seekby-0007', action: 'seekBy', delta: 0 }, { uid: 'host1' }, T0 + 14000);
  assert.equal(bad.code, 'BAD_DELTA');
  void cfg;
});
