# Spec Delta

## Purpose

Defines host and co-host authority and every meeting moderation control: assigning and removing co-hosts, muting participants and asking them to unmute, turning off cameras and asking them to turn cameras on, Mute All, disabling chat globally or blocking a participant's chat, locking the meeting, managing the waiting room, removing participants, and ending the meeting for everyone. Every rule is enforced by the server, with the client mirroring the same permission matrix for its controls.

## ADDED Requirements

### Requirement: Server-authoritative roles
Each admitted participant SHALL have exactly one role: `host`, `co-host`, or `participant`. The server SHALL assign `host` only via a valid host token or host promotion, `co-host` only when the host grants it, and `participant` otherwise; nonempty rooms SHALL have exactly one host. Role changes SHALL appear in room state, and client-supplied role fields MUST be ignored.

#### Scenario: Host starts as the only host
- **WHEN** the creator joins with the valid host token and guests join without it
- **THEN** the creator's role is `host`, each guest's role is `participant`, and there is exactly one host in room state

#### Scenario: Client cannot claim a role
- **WHEN** a guest includes or attempts to include a role or host flag in any client message
- **THEN** the server ignores it and the guest remains a `participant`

### Requirement: Server-side authorization and UI mirroring
The server SHALL check every moderation, settings, waiting-room, and end-meeting command against actor and target roles before applying it. Hosts MAY act on any other admitted participant, including co-hosts, and alone MAY assign co-hosts, Mute All, and end the meeting. Co-hosts MAY act only on regular participants and MAY manage lock, waiting room, and global chat. The UI SHALL mirror this matrix; unauthorized commands MUST get `permission-denied` without side effects.

#### Scenario: Host can act on co-hosts and participants
- **WHEN** the host sends an authorized moderation command for a co-host or a participant
- **THEN** the server applies the command and the host's UI offered that action for the target

#### Scenario: Co-host can moderate only regular participants
- **WHEN** a co-host sends an authorized target command for a `participant` role target
- **THEN** the server applies it, while the co-host's UI offers no target action for the host or for other co-hosts

#### Scenario: Co-host cannot use host-only commands
- **WHEN** a co-host sends `set-cohost`, `mute-all`, or `end-meeting`
- **THEN** the server replies `permission-denied`, changes nothing, and the co-host's UI does not show those controls

#### Scenario: Participant cannot moderate
- **WHEN** an admitted `participant` sends any moderation, settings, waiting-list, or end-meeting command, even if the UI were bypassed
- **THEN** the server replies `permission-denied` and no room state changes

#### Scenario: Co-host targets host or another co-host
- **WHEN** a co-host sends a participant-targeted moderation command such as mute, camera off, chat block, or kick against the host or another co-host
- **THEN** the server replies `permission-denied` and the target is unaffected

### Requirement: Assign and remove co-host
The host SHALL be able to promote any other admitted participant to co-host and demote any co-host to participant. Self or unknown targets MUST return `participant-not-found`. Successful changes SHALL update role state for everyone, adjust the target's controls, and show a notice. Co-hosts and participants MUST get `permission-denied`, and the host role MUST NOT be assignable or removable through this command.

#### Scenario: Host promotes a participant to co-host
- **WHEN** the host promotes an admitted participant to co-host
- **THEN** the server updates the target's role to `co-host` in room state for everyone, the target's UI gains co-host moderation controls and waiting-list access, and participants see a role-change notice

#### Scenario: Host removes a co-host
- **WHEN** the host demotes a co-host back to participant
- **THEN** the server updates that target's role to `participant`, their co-host-only controls and waiting-list view disappear, and other participants see the updated role badge and notice

#### Scenario: Host cannot change their own host role
- **WHEN** the host sends the co-host command targeting their own participant ID or an unknown ID
- **THEN** the server replies `participant-not-found` and role state is unchanged

#### Scenario: Non-host cannot assign co-host
- **WHEN** a co-host or participant sends the co-host command
- **THEN** the server replies `permission-denied` and no role changes

### Requirement: Mute a participant and ask to unmute
A host or co-host SHALL be able to force-mute an authorized target, setting audio disabled and locked, broadcasting state, and sending a moderation event naming the moderator. While locked, the target's track and toggle MUST stay off and the server MUST reject re-enabling. Ask-to-unmute SHALL clear the lock and send a prompt naming the moderator without enabling audio; the target MAY accept to enable an acquired track or dismiss, after which the unlocked toggle SHALL work.

#### Scenario: Moderator force-mutes a participant
- **WHEN** a host or co-host force-mutes an authorized target
- **THEN** the target's stored audio becomes disabled and audio-locked, the target's local audio track is disabled, every participant sees the muted indicator, and the target sees a notice naming the moderator

#### Scenario: Locked participant cannot unmute themselves
- **WHEN** an audio-locked participant tries to unmute using their own control or by sending media-state with audio enabled true
- **THEN** their outgoing audio stays off, the server keeps audio disabled, and the microphone toggle remains disabled

#### Scenario: Moderator asks a muted participant to unmute
- **WHEN** an authorized moderator sends ask-to-unmute for a target
- **THEN** the audio lock is cleared in room state, the target receives a prompt naming the moderator, and the target's audio remains disabled until the target accepts or unmutes themselves

#### Scenario: Target accepts the ask-to-unmute prompt
- **WHEN** a muted target with an acquired audio track accepts the prompt
- **THEN** their local audio track is enabled, their reported media state shows audio enabled to everyone, and the prompt closes

#### Scenario: Target dismisses the ask-to-unmute prompt
- **WHEN** a muted target dismisses the prompt
- **THEN** the prompt closes, their audio stays disabled, and their now-unlocked microphone toggle can still be used later

### Requirement: Turn off a participant's camera and ask to turn it on
A host or co-host SHALL be able to turn off an authorized target's camera, setting video disabled and locked, broadcasting state, and sending a moderation event naming the moderator. While locked, the target's video track and toggle MUST stay off and the server MUST reject re-enabling. Ask-to-turn-camera-on SHALL clear the lock and send a prompt naming the moderator without enabling video; the target MAY accept to enable an acquired track or dismiss, after which the unlocked toggle SHALL work.

#### Scenario: Moderator turns off a participant's camera
- **WHEN** a host or co-host turns off an authorized target's camera
- **THEN** the target's stored video becomes disabled and video-locked, the target's local video track is disabled, camera-off placeholders appear for that target on every screen, and the target sees a notice naming the moderator

#### Scenario: Locked participant cannot turn their camera back on
- **WHEN** a video-locked participant tries to enable their camera using their own control or by sending media-state with video enabled true
- **THEN** outgoing video stays off, the server keeps video disabled, and the camera toggle remains disabled

#### Scenario: Moderator asks for the camera to be turned on
- **WHEN** an authorized moderator asks a camera-off target to turn their camera on
- **THEN** the video lock is cleared in room state, the target receives a prompt naming the moderator, and the target's video remains off until the target accepts or enables it themselves

#### Scenario: Target accepts the ask-to-turn-camera-on prompt
- **WHEN** a camera-off target with an acquired video track accepts the prompt
- **THEN** their local video track is enabled, their reported media state shows video enabled to everyone, live video replaces the placeholder, and the prompt closes

### Requirement: Mute All
The host alone SHALL be able to issue Mute All, which force-mutes and audio-locks every other admitted participant, including co-hosts, in one command, broadcasting state and sending each target a moderation event. The host's own audio state MUST remain unchanged. Co-hosts and participants MUST receive `permission-denied`; muted targets stay locked until asked individually to unmute.

#### Scenario: Host mutes everyone else
- **WHEN** the host sends Mute All while co-hosts and participants are admitted
- **THEN** every admitted participant other than the host has audio disabled and audio-locked, receives a moderation mute event, and is muted in room state, while the host's audio state is unchanged

#### Scenario: Mute All includes co-hosts
- **WHEN** the host sends Mute All while a co-host is unmuted
- **THEN** that co-host is also muted and audio-locked and cannot unmute until asked to unmute

#### Scenario: Non-host cannot use Mute All
- **WHEN** a co-host or participant sends the Mute All command
- **THEN** the server replies `permission-denied` and no participant's audio or lock state changes

### Requirement: Chat moderation
A host or co-host SHALL be able to disable and re-enable chat globally; sends MUST get `chat-disabled` while disabled. A host MAY block or unblock any other admitted participant, and a co-host only regular participants; blocked targets MUST get `chat-blocked`, remain able to read, and have their composer disabled. Blocks SHALL persist while the target remains in the room and reset on leaving. Participants MUST NOT moderate chat.

#### Scenario: Moderator disables chat globally
- **WHEN** a host or co-host disables chat for everyone
- **THEN** room state reports chat disabled, every participant's composer is disabled with an explanation, and any send attempt receives `chat-disabled` without being broadcast

#### Scenario: Chat is re-enabled
- **WHEN** a host or co-host re-enables chat
- **THEN** room state reports chat enabled and participants can send messages again

#### Scenario: Moderator blocks a participant's chat
- **WHEN** a host or co-host blocks chat for an authorized target
- **THEN** room state shows the target as chat-blocked, the target's composer becomes disabled with a blocked explanation, the target still receives messages from others, and their send attempt receives `chat-blocked`

#### Scenario: Moderator unblocks a participant's chat
- **WHEN** an authorized moderator unblocks a blocked participant
- **THEN** room state clears the blocked flag, the participant's composer is re-enabled, and they can send messages again

#### Scenario: Co-host cannot block host or co-host chat
- **WHEN** a co-host tries to block chat for the host or another co-host
- **THEN** the server replies `permission-denied` and the target's chat-block flag is unchanged

#### Scenario: Participant cannot moderate chat
- **WHEN** a participant sends global chat-disable or participant chat-block commands
- **THEN** the server replies `permission-denied` and chat state is unchanged

### Requirement: Kick a participant
The host MAY kick any other admitted participant, including a co-host; a co-host MAY kick only regular participants. The host MUST NOT be kickable, self-kicks MUST return `participant-not-found`, and co-hosts MUST NOT kick co-hosts. A kicked target SHALL receive `removed` (`kicked`) naming the actor, close with `4006`, disappear for remaining participants, and see Home only. Kicks SHALL NOT be persistent bans, and old locks or blocks SHALL NOT carry over to a later join.

#### Scenario: Host kicks a participant
- **WHEN** the host kicks an admitted participant
- **THEN** the target receives `removed` with reason `kicked` and the host's identity, is disconnected, disappears from every remaining participant's tiles and participant list, and sees an ended screen without Rejoin

#### Scenario: Co-host kicks a regular participant
- **WHEN** a co-host kicks an admitted `participant`-role target
- **THEN** the kick succeeds with the co-host identified as the actor

#### Scenario: Host cannot be kicked and co-hosts cannot kick co-hosts
- **WHEN** a co-host tries to kick the host or another co-host, or any moderator tries to kick themselves
- **THEN** the server rejects the command (`permission-denied` for the host/co-host targets, `participant-not-found` for self or unknown IDs) and nobody is removed

#### Scenario: Kicked visitor may rejoin later
- **WHEN** a kicked visitor performs a new join while the room is unlocked and the waiting room allows them in
- **THEN** they are admitted as a fresh participant without old session locks or chat blocks

### Requirement: Lock meeting
A host or co-host SHALL be able to lock and unlock the meeting. While locked, new joins without a valid host token MUST be rejected with `room-locked` and close `4004`, while a valid host token SHALL still be admitted. Locking MUST NOT disturb admitted participants or waiting visitors, SHALL broadcast the setting, and MUST be denied to regular participants.

#### Scenario: Moderator locks the meeting
- **WHEN** a host or co-host locks the meeting
- **THEN** room state reports the room locked, new guests without a host token are rejected as locked, and the active call and waiting list are unaffected

#### Scenario: Host token enters a locked meeting
- **WHEN** a visitor with the valid host token joins while the meeting is locked
- **THEN** the server admits the visitor and does not reject with `room-locked`

#### Scenario: Moderator unlocks the meeting
- **WHEN** a host or co-host unlocks the meeting
- **THEN** room state reports the room unlocked and an eligible guest can join again

#### Scenario: Participant cannot lock or unlock
- **WHEN** a `participant`-role client sends a lock command
- **THEN** the server replies `permission-denied` and the lock state does not change

### Requirement: Waiting room management
A host or co-host SHALL be able to toggle the waiting room and admit or reject waiters, and only moderators SHALL see the waiting list. Admission SHALL send `joined` and update state, or return `room-full` at the optional cap; rejection SHALL send `removed` reason `waiting-rejected` and close `4005`. Disabling the waiting room SHALL auto-admit waiters in arrival order regardless of lock, rejecting capacity overflow as full. Participants MUST get `permission-denied`.

#### Scenario: Moderator enables the waiting room
- **WHEN** a host or co-host enables the waiting room
- **THEN** room state reports it enabled for everyone, existing admitted participants and waiters are unaffected, and the next non-host join waits for approval

#### Scenario: Moderator admits a waiting visitor
- **WHEN** a host or co-host admits a waiting visitor while capacity allows
- **THEN** the visitor leaves the waiting list, receives `joined`, and appears in every admitted participant's snapshot and UI

#### Scenario: Moderator rejects a waiting visitor
- **WHEN** a host or co-host rejects a waiting visitor
- **THEN** the visitor leaves the waiting list, receives `removed` with reason `waiting-rejected` naming the moderator, and is closed with `4005`

#### Scenario: Moderator disables the waiting room with waiters present
- **WHEN** a host or co-host disables the waiting room while visitors are waiting
- **THEN** all waiting visitors are admitted in arrival order regardless of lock state, except that any overflow caused by a configured optional capacity receives `room-full` and closes with `4002`

#### Scenario: Participant cannot manage the waiting room
- **WHEN** a regular participant sends waiting-room toggle, admit, or reject commands
- **THEN** the server replies `permission-denied` and the waiting list and settings are unchanged

### Requirement: End meeting for everyone
The host alone SHALL be able to end the meeting for everyone. This SHALL immediately delete the room, send every admitted participant and waiter `removed` with reason `meeting-ended` and the host's identity, and close all sockets with `4007`, including the host's. The host's own event SHALL carry the host's ID in `byId`. The room SHALL then report not found and clients SHALL show Home only. Non-hosts MUST get `permission-denied`.

#### Scenario: Host ends the meeting with participants and waiters present
- **WHEN** the host ends the meeting for everyone
- **THEN** the room is deleted, every admitted participant and waiting visitor receives `removed` with reason `meeting-ended` and the host's identity, all sockets close with `4007`, and all clients show the host-ended screen without Rejoin

#### Scenario: Host's own ended screen reflects their action
- **WHEN** the host ends the meeting and receives their own `removed` event with `byId` equal to their participant ID
- **THEN** the host's ended screen says they ended the meeting for everyone and offers Home only

#### Scenario: Room no longer exists after ending
- **WHEN** someone opens the room link or tries to join after the host ended the meeting
- **THEN** the room is reported as not found and no one can join

#### Scenario: Non-host cannot end the meeting
- **WHEN** a co-host or participant sends the end-meeting command
- **THEN** the server replies `permission-denied`, the room remains active, and nobody is disconnected
