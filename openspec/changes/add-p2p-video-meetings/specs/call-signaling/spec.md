# Spec Delta

## Purpose

Pairs two participants in a room over a real-time signaling channel: admitting or rejecting joins, announcing presence, relaying WebRTC session data and media state between the pair, and cleaning up when a participant leaves or disconnects. Media itself never passes through the signaling channel.

## ADDED Requirements

### Requirement: Join admission
The signaling server SHALL admit a join request only when the room exists, the room has fewer than two connected participants, and the display name is 1 to 40 characters after trimming. A rejected request MUST receive a reason — room not found, room full, or invalid name — and MUST NOT enroll the requester or notify the room's participants.

#### Scenario: First participant joins an empty room
- **WHEN** a client sends a valid join request for an existing empty room
- **THEN** the server admits the participant with a unique participant identity and a snapshot listing no other participant

#### Scenario: Second participant joins
- **WHEN** a client sends a valid join request for a room that already has one connected participant
- **THEN** the server admits the participant and the snapshot lists the existing participant with their display name and latest media state

#### Scenario: Join for an unknown room
- **WHEN** a client requests to join a room ID that does not exist
- **THEN** the server rejects the request with a room-not-found reason and enrolls nobody

#### Scenario: Join when the room is full
- **WHEN** a client requests to join a room that already has two connected participants
- **THEN** the server rejects the request with a room-full reason and the existing participants receive no notification

#### Scenario: Join with an invalid display name
- **WHEN** a client sends a join request with a blank or over-long display name
- **THEN** the server rejects the request with an invalid-name reason and enrolls nobody

### Requirement: Presence notifications
When a participant is admitted, the other participant already in the room SHALL receive a peer-joined event containing the newcomer's display name and media state. When a participant leaves or disconnects, the server SHALL send the remaining participant a peer-left event identifying that participant. Presence events SHALL be delivered only to the other participant in the same room.

#### Scenario: Existing participant is notified of a newcomer
- **WHEN** a second participant is admitted to a room
- **THEN** the first participant receives a peer-joined event with the newcomer's display name and media state

#### Scenario: Remaining participant is notified when the peer leaves
- **WHEN** a participant leaves or their signaling connection closes
- **THEN** the other participant in the room receives a peer-left event identifying the departed participant

#### Scenario: Presence events stay within the room
- **WHEN** a participant joins or leaves one room
- **THEN** participants connected to other rooms receive no events about that room

### Requirement: Session description relay
The server SHALL relay WebRTC offer and answer messages from a participant to the other participant in the same room, preserving the payload and identifying the sender. A session description MUST NOT be relayed when the sender is not admitted to a room or when the room has no other participant; in that case the sender SHALL receive an error and the message SHALL be dropped.

#### Scenario: Offer is relayed to the peer
- **WHEN** one participant sends an offer while the other participant is connected in the same room
- **THEN** the other participant receives the offer with the sender's participant identity and an unchanged payload

#### Scenario: Answer is relayed back
- **WHEN** the second participant sends an answer to the offer
- **THEN** the first participant receives the answer with the sender's participant identity

#### Scenario: Offer is sent with no peer present
- **WHEN** a participant sends an offer while alone in the room
- **THEN** the server sends an error to the sender and relays nothing

### Requirement: ICE candidate relay
The server SHALL relay ICE candidates from a participant to the other participant in the same room, preserving the candidate data and identifying the sender. A candidate sent while no other participant is present SHALL be dropped without error and without disconnecting the sender.

#### Scenario: Candidate reaches the peer
- **WHEN** one participant sends an ICE candidate while the other participant is connected in the same room
- **THEN** the other participant receives the candidate with the sender's identity and unchanged candidate data

#### Scenario: Candidate sent with no peer is dropped
- **WHEN** a participant sends an ICE candidate while alone in the room
- **THEN** the server drops the candidate and keeps the sender connected

### Requirement: Media state relay and snapshot
After joining, a participant SHALL be able to report whether their microphone and camera are enabled. The server SHALL forward the latest state to the other participant and SHALL retain it so that the snapshot given to a newly admitted participant reflects the existing participant's most recent microphone and camera state.

#### Scenario: Toggling media state notifies the peer
- **WHEN** a participant reports that their camera is disabled while the other participant is connected
- **THEN** the other participant receives a media-state event showing the camera as disabled

#### Scenario: Newcomer receives the existing state
- **WHEN** the first participant has their camera disabled and a second participant is admitted
- **THEN** the second participant's snapshot shows the first participant's camera as disabled

### Requirement: Leave and disconnect handling
A participant SHALL be able to send an explicit leave message. When a signaling connection closes for any reason, the server SHALL remove the participant from the room within 30 seconds of the drop, send the peer-left event to the other participant, and free the slot. A removed participant MUST NOT receive further room events or have messages relayed on their behalf.

#### Scenario: Explicit leave frees the slot
- **WHEN** a participant sends a leave message
- **THEN** the server removes them, notifies the other participant with peer-left, and a subsequent join request is admitted

#### Scenario: Abrupt disconnect is cleaned up
- **WHEN** a participant's signaling connection drops without a leave message
- **THEN** within 30 seconds the server removes them, sends peer-left to the other participant, and frees the slot

### Requirement: Message validation and limits
The server SHALL accept only recognized signaling messages with valid structure and a size of at most 64 KiB. Malformed, oversized, or unrecognized messages MUST be rejected with an error to the sender without changing room state or affecting other participants; the server SHALL close the connection if the sender has not completed a valid join.

#### Scenario: Malformed message after joining
- **WHEN** an admitted participant sends malformed or unrecognized data
- **THEN** the server returns an error to that sender, keeps the room state unchanged, and leaves the other participant unaffected

#### Scenario: Oversized message is rejected
- **WHEN** a client sends a signaling message larger than 64 KiB
- **THEN** the server rejects it with an error and relays nothing

#### Scenario: Invalid first message closes the connection
- **WHEN** a connection sends malformed data before completing a valid join
- **THEN** the server closes that connection without enrolling anyone

### Requirement: Origin restriction
The server SHALL accept signaling connection upgrades only when the request carries an `Origin` header matching its configured list of allowed origins. Upgrade requests from any other origin, or without an `Origin` header, MUST be rejected before a signaling connection is established.

#### Scenario: Allowed origin connects
- **WHEN** a client opens a signaling connection with an `Origin` header listed in the server configuration
- **THEN** the server accepts the upgrade and allows the client to send a join request

#### Scenario: Unlisted or missing origin is rejected
- **WHEN** a client opens a signaling connection with an unlisted `Origin` header or without one
- **THEN** the server rejects the upgrade and no participant is enrolled
