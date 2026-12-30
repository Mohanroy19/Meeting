# Spec Delta

## Purpose

Coordinates a multi-participant meeting room over a real-time signaling channel: admitting, waiting, and rejecting joins; broadcasting authoritative room state, roles, settings, and the waiting list; relaying WebRTC session data between mesh peers; enforcing media locks and chat rules; routing moderation commands; announcing removals; and cleaning up when participants leave or disconnect. Media itself never passes through the signaling channel.

## ADDED Requirements

### Requirement: Join handshake and admission
The first valid message SHALL be a `join` with room ID, display name, and optional host token; other first messages MUST close with `4000`. The server SHALL admit only valid existing-room joins allowed by capacity, lock, and waiting-room rules, returning `error` plus `4001`–`4004` on rejection. Admission SHALL send `joined` with self, every admitted participant, settings, and moderator-only waiting list, cancel expiry, and broadcast `room-state`.

#### Scenario: First participant joins with a host token
- **WHEN** a client sends a valid first `join` with the room's host token and a valid name
- **THEN** the server admits them as `host`, sends `joined` listing themselves and the default room settings, and the waiting list is included because they are a moderator

#### Scenario: A guest joins an already populated room
- **WHEN** a client sends a valid `join` without a host token to an unlocked room with admitted participants
- **THEN** the server admits them as `participant`, sends `joined` with all existing participants and their latest media state, and sends updated `room-state` to the existing participants

#### Scenario: A third and later guest joins under the default configuration
- **WHEN** additional clients send valid joins to a room that already has two or more admitted participants and no optional cap is configured
- **THEN** the server admits each of them and includes every admitted participant in the room snapshots

#### Scenario: Join for an unknown room
- **WHEN** a client sends a valid `join` for a room ID that does not exist
- **THEN** the server sends `error` with code `room-not-found` and closes the connection with `4001` without admitting anyone

#### Scenario: Join when the optional capacity is full
- **WHEN** an operator configured a capacity limit, the room has that many admitted participants, and a client sends a valid `join`
- **THEN** the server sends `error` with code `room-full` and closes the connection with `4002`, and existing participants receive no event

#### Scenario: Join while locked or with an invalid name
- **WHEN** a client without a valid host token joins a locked room, or a client sends an invalid display name
- **THEN** the server sends `room-locked` with close `4004` or `invalid-name` with close `4003` respectively and admits nobody

#### Scenario: Invalid first message
- **WHEN** a connection sends malformed or unrecognized data before a valid `join`
- **THEN** the server closes that connection with `4000` without enrolling anyone

### Requirement: Waiting room handshake
A waitlisted visitor SHALL receive `waiting` with waiting identity, be added to the moderator-visible waiting list, and get no peer signaling or media state. Waiters MAY send only `leave`; other messages MUST get `not-joined`. Admission SHALL send `joined`; rejection SHALL send `removed` (`waiting-rejected`, close `4005`); leave or disconnect SHALL remove them. Disabling the waiting room SHALL auto-admit waiters in arrival order, rejecting overflow with `room-full` (`4002`).

#### Scenario: Visitor is placed in the waiting room
- **WHEN** a client without a valid host token joins a room whose waiting room is enabled
- **THEN** the server sends `waiting` to that client, adds it to the waiting list, and sends updated `room-state` with the waiting list to hosts and co-hosts only

#### Scenario: Waiting visitor attempts another action
- **WHEN** a client in the waiting state sends any valid message other than `leave`
- **THEN** the server replies with `error` code `not-joined`, keeps the visitor waiting, and notifies nobody else

#### Scenario: Waiting visitor is admitted
- **WHEN** a host or co-host admits a waiting visitor and capacity allows
- **THEN** the server sends `joined` to that visitor and updated `room-state` to every admitted participant

#### Scenario: Waiting visitor is rejected
- **WHEN** a host or co-host rejects a waiting visitor
- **THEN** the server sends that visitor `removed` with reason `waiting-rejected` and the moderator's identity, then closes the connection with `4005`

#### Scenario: Waiting visitor leaves or disconnects
- **WHEN** a waiting visitor sends `leave` or their connection drops
- **THEN** the server removes them from the waiting list and sends updated `room-state` to hosts and co-hosts

#### Scenario: Waiting room is disabled with visitors waiting
- **WHEN** a host or co-host disables the waiting room while visitors are waiting and optional capacity permits
- **THEN** the server admits every waiting visitor in arrival order regardless of whether the meeting is locked

### Requirement: Room state snapshots and broadcasts
The server SHALL broadcast authoritative `room-state` to every admitted participant whenever membership, roles, media state, device locks, chat flags, settings, or the waiting list change, including to the participant causing the change. Each snapshot SHALL contain `self`, every admitted participant's `PeerInfo`, settings, and a moderator-only waiting list. Snapshots MUST NOT expose secrets or waiting visitors to non-moderators.

#### Scenario: Membership change updates everyone
- **WHEN** a new participant is admitted to a room with existing admitted participants
- **THEN** every admitted participant receives a `room-state` snapshot listing all admitted participants and their current roles and flags

#### Scenario: Media state change updates everyone
- **WHEN** an admitted participant reports a valid `media-state` change
- **THEN** every admitted participant receives `room-state` reflecting the new media state and any server-enforced locks

#### Scenario: Waiting list is visible only to moderators
- **WHEN** a participant with the `participant` role receives a room snapshot while visitors are waiting
- **THEN** the snapshot's waiting list is empty, while the snapshot sent to the host or a co-host contains the waiting visitors

#### Scenario: Promotion immediately updates permissions in state
- **WHEN** the host promotes a participant to co-host
- **THEN** every admitted participant receives `room-state` showing the target's role as `co-host`, and that target's own `self.role` is `co-host` in its snapshot

### Requirement: Targeted full-mesh relay
The server SHALL relay `offer`, `answer`, and `restart-request` to the admitted same-room participant named by `to`, adding `from` and preserving payloads. Unknown, self, or absent targets MUST get `participant-not-found`. Valid `ice-candidate` messages SHALL be relayed to their target with `from`; unknown targets MUST be dropped silently. Relay MUST never cross rooms.

#### Scenario: Message reaches only its target among several peers
- **WHEN** participant A sends an `offer` with `to` set to participant B in a room that also contains participant C
- **THEN** B receives the offer with `from` set to A's participant ID and unchanged SDP, and C receives nothing

#### Scenario: Answer and restart request are relayed back
- **WHEN** B sends an `answer` or `restart-request` with `to` set to A
- **THEN** A receives it with `from` set to B's participant ID and unchanged payload

#### Scenario: Session message to an unknown or absent target
- **WHEN** an admitted participant sends an `offer` or `restart-request` to an unknown or departed participant ID, or to themselves
- **THEN** the server sends `error` code `participant-not-found` to the sender and relays nothing

#### Scenario: ICE candidate for an unknown target is dropped
- **WHEN** an admitted participant sends an `ice-candidate` to a target that is not an admitted participant in the room
- **THEN** the server drops the candidate silently and keeps the sender connected

#### Scenario: Relay never crosses rooms
- **WHEN** a participant in one room addresses a participant ID that belongs to a different room
- **THEN** the server treats the target as absent for that room and never delivers the message across rooms

### Requirement: Media state and moderator device locks
`media-state` SHALL update stored flags and broadcast `room-state`, except that a locked microphone MUST stay disabled. Force-mute SHALL disable the target and set the microphone lock; camera-off SHALL disable video without locking it (only the target re-enables their camera). Both SHALL broadcast state and send a `moderation` event. Ask commands SHALL prompt without enabling the device.

#### Scenario: Media toggle is reflected in room state
- **WHEN** an admitted participant reports camera disabled
- **THEN** the server stores the camera flag as disabled and every admitted participant receives `room-state` showing it disabled

#### Scenario: Locked device cannot be re-enabled by the participant
- **WHEN** a participant whose audio is locked sends `media-state` with audio enabled true
- **THEN** the server keeps audio disabled in authoritative state, broadcasts that state, and does not clear the lock

#### Scenario: Force mute and camera off notify the target
- **WHEN** an authorized moderator force-mutes a target or turns off a target's camera
- **THEN** the target's stored media flag becomes disabled, the matching lock becomes true, everyone receives `room-state`, and the target receives a targeted `moderation` event naming the moderator and action

#### Scenario: Ask clears the lock but does not enable the device
- **WHEN** an authorized moderator asks a muted target to unmute or asks a camera-off target to turn on their camera
- **THEN** the matching lock becomes false in `room-state`, the target receives a targeted `moderation` prompt, and the target's media flag remains disabled until the target enables the device and reports it

### Requirement: Chat relay and enforcement
`chat` text MUST be 1–2000 trimmed characters; valid messages SHALL be broadcast as `{ id, from, name, text, sentAt }` to every admitted participant including the sender, and MUST NOT be stored or replayed to later joiners. Disabled chat MUST return `chat-disabled`, blocked senders `chat-blocked`, and invalid text `invalid-message`. Blocked participants SHALL still receive messages from others.

#### Scenario: Message is broadcast to everyone including the sender
- **WHEN** an admitted participant sends valid chat text
- **THEN** every admitted participant in that room, including the sender, receives a `chat` event with the server-assigned ID, sender ID, sender name, trimmed text, and timestamp

#### Scenario: Late joiner receives no chat history
- **WHEN** a participant joins after earlier chat messages were exchanged
- **THEN** the new participant's snapshots contain no prior chat messages and the server does not replay them

#### Scenario: Chat disabled or sender blocked
- **WHEN** chat is disabled globally or the sender is individually blocked and that participant sends a `chat` message
- **THEN** the server returns `chat-disabled` or `chat-blocked` respectively to the sender and broadcasts nothing

#### Scenario: Blocked participant can still read
- **WHEN** one participant is individually blocked from chat and another admitted participant sends a valid message
- **THEN** the blocked participant still receives the broadcast message

#### Scenario: Empty or over-long chat is rejected
- **WHEN** an admitted participant sends chat text that is empty after trimming or longer than 2000 characters
- **THEN** the server returns `invalid-message` to the sender and broadcasts nothing

### Requirement: Moderation command authorization
Every moderation, settings, waiting-room, and end-meeting command MUST be checked against server-side actor and target roles before any state change. Authorized commands SHALL take effect with the required broadcasts and targeted events. Unauthorized commands MUST receive `permission-denied` without side effects; missing targets, waiters, and capacity overflows MUST return `participant-not-found`, `waiting-not-found`, or `room-full`.

#### Scenario: Authorized command changes state
- **WHEN** an admitted moderator sends a command their role permits for a valid target
- **THEN** the server applies it, broadcasts updated room state, and sends any required targeted prompt or moderation event

#### Scenario: Unauthorized command is rejected without side effects
- **WHEN** an admitted participant sends a moderation or settings command their role does not permit, even if the client UI would normally hide it
- **THEN** the server sends `permission-denied` to that sender and broadcasts no state change or target notification

#### Scenario: Missing target is reported
- **WHEN** an authorized moderator sends a participant-targeted command for an unknown or departed participant ID, or a waiting-list command for a missing waiting ID
- **THEN** the server replies `participant-not-found` or `waiting-not-found` respectively and changes nothing

### Requirement: Removal events and close codes
The server SHALL send `removed` with `reason` (`kicked`, `meeting-ended`, or `waiting-rejected`), `byId`, and `byName`, then close with `4006`, `4007`, or `4005` respectively, and deliver no further events or relay that connection's messages. The host's own `meeting-ended` event SHALL carry the host's ID in `byId`.

#### Scenario: Kicked participant is notified and closed
- **WHEN** an authorized moderator kicks a participant
- **THEN** the target receives `removed` with reason `kicked` and the moderator's ID and name, then the socket closes with `4006`, and remaining admitted participants receive updated room state

#### Scenario: Waiting-rejected visitor is notified and closed
- **WHEN** a moderator rejects a waiting visitor
- **THEN** the visitor receives `removed` with reason `waiting-rejected` and the moderator's ID and name, then the socket closes with `4005`

#### Scenario: Everyone is removed when the meeting ends
- **WHEN** the host ends the meeting for everyone
- **THEN** every admitted participant and waiting visitor receives `removed` with reason `meeting-ended` and the host's ID and name, and every socket is closed with `4007`; the host's own message has `byId` equal to the host's participant ID

### Requirement: Leave, disconnect, and liveness handling
A participant or waiter MAY send `leave`, after which the server SHALL remove them and close with `1000`. Dropped or heartbeat-dead connections SHALL be removed within 30 seconds, with updated room state broadcast and host transfer as needed, and MUST receive no further events. Removing the last admitted participant SHALL return the room to grace-period expiry.

#### Scenario: Explicit leave removes and closes cleanly
- **WHEN** an admitted participant sends `leave`
- **THEN** the server removes them, sends updated `room-state` to remaining admitted participants, and closes the sender's socket with `1000`

#### Scenario: Abrupt disconnect is cleaned up
- **WHEN** an admitted participant's signaling connection drops without a `leave` message
- **THEN** within 30 seconds the server removes them, updates room state for remaining participants, and transfers host authority if they were host and others remain

#### Scenario: Removed participant gets no further traffic
- **WHEN** a participant has left, been kicked, or lost their connection
- **THEN** the server does not send them later room events or relay messages they send

#### Scenario: Last admitted participant leaves
- **WHEN** the last admitted participant leaves or disconnects
- **THEN** the room stays available for the configured grace period before expiring, while the room remains findable during grace

### Requirement: Message validation and limits
The server SHALL accept only schema-valid client messages of at most 64 KiB and SHALL ignore client-supplied role or host flags. Invalid frames MUST return `invalid-message`, oversized application frames `message-too-large`, without state change; frames over the 256 KiB WebSocket hard limit MUST close with `1009`.

#### Scenario: Malformed message after joining
- **WHEN** an admitted participant sends malformed JSON or a message that fails schema validation
- **THEN** the server returns `invalid-message` to that sender, keeps room state unchanged, and leaves other participants unaffected

#### Scenario: Oversized application message is rejected
- **WHEN** a client sends a signaling message larger than 64 KiB but within the WebSocket hard limit
- **THEN** the server returns `message-too-large` to that sender and relays nothing

#### Scenario: Frame beyond the hard limit closes the socket
- **WHEN** a client sends a WebSocket frame larger than the configured 256 KiB hard limit
- **THEN** the server closes that connection with `1009` without admitting or updating anyone

### Requirement: Origin restriction
The server SHALL accept signaling connection upgrades only when the request targets `/ws` and carries an `Origin` header matching its configured list of allowed origins. Upgrade requests from any other origin, or without an `Origin` header, MUST be rejected with HTTP `403` before a signaling connection is established, and other paths MUST be rejected with `404`.

#### Scenario: Allowed origin connects
- **WHEN** a client opens `/ws` with an `Origin` header listed in the server configuration
- **THEN** the server accepts the upgrade and allows the client to send a join request

#### Scenario: Unlisted or missing origin is rejected
- **WHEN** a client opens `/ws` with an unlisted `Origin` header or without one
- **THEN** the server rejects the upgrade with `403` and no participant is enrolled
