# Spec Delta

## Purpose

Delivers the in-browser meeting experience: local preview before joining, direct encrypted full-mesh audio and video among every admitted participant, a live participant list and group tiles, microphone and camera controls with moderator overrides, chat, waiting-for-approval and moderation prompts, clear per-peer connection feedback, and reason-specific exits.

## ADDED Requirements

### Requirement: Lobby preview before joining
On the room page before joining, the app SHALL request camera and microphone access and, when the camera is granted, show a live local preview to the visitor. The local preview MUST be muted so the visitor never hears their own microphone, and local media SHALL be released when the visitor leaves the page without joining.

#### Scenario: Camera preview appears in the lobby
- **WHEN** a visitor opens a room page and grants camera and microphone access
- **THEN** the lobby shows the visitor's live camera preview without echoing their microphone through their own speakers

#### Scenario: Preview stops when leaving the lobby
- **WHEN** the visitor navigates away from the room page without joining
- **THEN** the camera and microphone are released and the preview stops

### Requirement: Device acquisition with fallback
When joining, the app SHALL first request camera and microphone together. If that fails it MUST retry with microphone only, and if that also fails it SHALL still join in receive-only mode. In any reduced mode the participant SHALL see a notice naming the unavailable devices, and toggles for devices that were not acquired SHALL be disabled. The same fallback applies to every participant regardless of how many others are in the room.

#### Scenario: Camera and microphone are available
- **WHEN** a visitor with working camera and microphone joins
- **THEN** the participant publishes both audio and video to every connected peer

#### Scenario: Camera unavailable but microphone available
- **WHEN** the combined request fails but a microphone-only request succeeds
- **THEN** the participant joins publishing audio only, sees a camera-off placeholder and a notice, and every other participant hears audio and sees the camera-off placeholder for them

#### Scenario: Both devices unavailable
- **WHEN** both the combined request and the microphone-only retry fail
- **THEN** the participant still joins in receive-only mode, sees a notice about the unavailable devices, and every other participant sees muted and camera-off indicators for them

### Requirement: Automatic full-mesh media connections
On admission, the app SHALL automatically establish a direct encrypted WebRTC audio/video connection between the participant and every other admitted participant using STUN and any configured TURN, with one deterministic initiator per pair. Both sides SHALL create a fresh link for each newcomer and tear down links for departed peers without disturbing other pairs. Media MUST NOT pass through the signaling server.

#### Scenario: Three or more participants connect pairwise
- **WHEN** three or more participants are admitted to the same room
- **THEN** each browser establishes a direct connection with every other participant, each shows a tile for every other participant with live media when available, and each participant can hear all others

#### Scenario: A new participant joins an existing call
- **WHEN** a new participant is admitted while two or more participants are already connected
- **THEN** both the newcomer and every existing participant automatically create links for the new pairs without reloading, and existing pairs remain connected

#### Scenario: One participant leaves a multi-party call
- **WHEN** one participant leaves or is removed from a call with three or more participants
- **THEN** every remaining participant tears down only the link to that participant, removes their tile, and stays connected to the other peers

#### Scenario: Connection uses TURN when supplied and direct paths fail
- **WHEN** TURN servers are configured and the network blocks a direct path between two browsers
- **THEN** their connection still succeeds through TURN without additional user action

### Requirement: Solo waiting state and group presence
While admitted and alone, the participant SHALL see a waiting view with the shareable link, copy control, local preview, and controls. With one or more peers the page SHALL switch to the group call layout without reload. Each join or leave SHALL update tiles and the participant list live with a status notice; when the last peer leaves, the solo view SHALL return with the link.

#### Scenario: Alone in the room
- **WHEN** a participant joins an empty room
- **THEN** the room page shows a waiting view with the room link, a copy control, and the participant's local preview

#### Scenario: Another participant joins
- **WHEN** another participant is admitted to the room
- **THEN** the page switches to the call layout and displays the new participant's tile without reloading

#### Scenario: One of several peers leaves
- **WHEN** one of several remote participants leaves or disconnects
- **THEN** the remaining participants see a notice that the participant left, that participant's tile is removed, and the call with the other peers continues

#### Scenario: The last peer leaves
- **WHEN** the only remote participant leaves or disconnects
- **THEN** the remaining participant returns to the solo waiting view with the room link and a left notice

#### Scenario: A new participant joins after the room is empty of peers
- **WHEN** a new visitor joins after all previous peers left
- **THEN** a fresh connection is established between the remaining participant and the new visitor

### Requirement: Group call layout, participant list, and accessibility
The call view SHALL render a responsive tile for the local participant and every remote admitted participant, plus a participant list of all admitted participants. Entries SHALL show display name, a local "You" marker, Host/Co-host badges, camera-off initial placeholders, and muted indicators, all updated live. The layout MUST avoid horizontal overflow at desktop and 375 px mobile widths, and controls MUST be semantic, keyboard-operable, and focus-visible.

#### Scenario: Group tiles and participant list show everyone
- **WHEN** three or more participants are admitted
- **THEN** each participant sees their own tile and a tile for every other admitted participant, and the participant list contains the same names with the local entry marked "You"

#### Scenario: Role badges follow room state
- **WHEN** the host promotes a participant to co-host
- **THEN** the participant list and that participant's tile update to show the Co-host badge without a reload

#### Scenario: Mobile layout does not overflow
- **WHEN** the call view with side panels is displayed at 375×667
- **THEN** tiles, controls, and panels fit without horizontal scrolling and remain keyboard reachable

### Requirement: Microphone and camera toggles with moderator locks
Each participant SHALL toggle microphone and camera independently without dropping peer connections unless locked by a moderator, with accessible controls disabled when no track exists. A moderator force-off SHALL disable the local track immediately, show a notice naming them, and keep that toggle disabled until unlock. Ask prompts SHALL offer accept and dismiss; accepting SHALL enable an acquired track and signal state; dismissing SHALL only close. After unlock the toggle SHALL work.

#### Scenario: Microphone is muted and unmuted by the participant
- **WHEN** an unlocked participant turns their microphone off during a call
- **THEN** other participants stop hearing them and see a muted indicator, the call stays connected, and turning the microphone back on restores audio and clears the indicator

#### Scenario: Camera is turned off and on by the participant
- **WHEN** an unlocked participant turns their camera off during a call
- **THEN** both the local and remote tiles show a camera-off placeholder for that participant while the call stays connected, and turning the camera back on restores live video

#### Scenario: Moderator force-mute disables the local control
- **WHEN** a host or co-host force-mutes a participant
- **THEN** that participant's outgoing audio stops immediately, their tile and the other participants' tiles show muted, their microphone toggle is disabled, and a notice naming the moderator is shown

#### Scenario: Participant accepts an ask-to-unmute prompt
- **WHEN** a muted participant receives an ask-to-unmute prompt from a moderator and selects the accept action while an audio track exists
- **THEN** the local audio track is enabled, the updated media state is signaled, other participants stop seeing muted, and the prompt clears

#### Scenario: Participant dismisses an ask prompt
- **WHEN** a participant selects dismiss on an ask-to-unmute or ask-to-turn-camera-on prompt
- **THEN** the prompt clears without enabling the device, and the participant can still enable it later with their own unlocked toggle

#### Scenario: Moderator turns off a participant's camera
- **WHEN** a host or co-host turns off a participant's camera
- **THEN** outgoing video stops immediately, camera-off placeholders appear in every tile for that participant, their camera toggle is disabled, and a notice naming the moderator is shown

### Requirement: Moderation and room-change feedback
The app SHALL announce joins, leaves, role changes, settings changes, chat block/unblock, other participants' kicks, and failed commands using dismissible accessible notices: polite status for routine changes and alert-style prompts for targeted asks or forced actions. Notices and prompts MUST NOT block calling controls and MUST NOT be the enforcement mechanism.

#### Scenario: Role change is announced
- **WHEN** a participant is promoted to co-host
- **THEN** participants receive a status notice about the role change and the promoted participant's moderation controls appear

#### Scenario: Moderator command failure surfaces to the sender
- **WHEN** the server rejects a moderation command with an error
- **THEN** the client that sent the command shows a dismissible notice explaining the failure while keeping the current call and room state intact

#### Scenario: Ask prompt is announced as an alert
- **WHEN** a participant receives an ask-to-unmute prompt
- **THEN** an alert-style prompt appears naming the moderator with accept and dismiss actions

### Requirement: Connection status and per-peer recovery
The UI SHALL show connecting until all remote links connect and connected when media can flow with every peer. Failed links SHALL recover automatically for up to 15 seconds, then count as lost, with per-tile indicators showing reconnecting or lost peers. Aggregate status SHALL be interrupted when some links are lost, lost when all are lost, else connecting or connected. An all-lost overlay SHALL offer Retry and Leave; Retry SHALL re-establish every non-connected link without reloading.

#### Scenario: Connecting changes to connected
- **WHEN** all peer connections are being established and then succeed
- **THEN** the UI shows a connecting status followed by a connected status

#### Scenario: Transient interruption recovers automatically
- **WHEN** a peer connection is briefly interrupted and automatic recovery succeeds
- **THEN** media resumes and no persistent connection-lost notice is shown

#### Scenario: One peer link fails in a multi-party call
- **WHEN** one of three peer links fails to recover within 15 seconds while the other links remain connected
- **THEN** the remaining calls stay connected, the failing peer's tile shows a reconnecting or lost indicator, and the aggregate status is interrupted rather than connected

#### Scenario: All peer links are lost
- **WHEN** all remote peer links fail to recover within 15 seconds
- **THEN** the participant sees a connection-lost notice with retry and leave actions, and choosing retry re-establishes non-connected links without a page reload

### Requirement: In-call chat experience
Admitted participants SHALL have a Chat panel in the solo and group call views, hidden in the lobby and waiting-for-approval. It SHALL show sender names and plain text in order, an empty state, and a labelled composer with Send. Own echoed and incoming messages SHALL appear; when chat is disabled or the local user is blocked, the composer MUST be disabled with an explanation while received messages remain visible. History SHALL start empty on admission.

#### Scenario: Participants exchange chat messages
- **WHEN** one participant sends a chat message
- **THEN** the message appears with the sender's name in the chat panel of every admitted participant, including the sender, and the sender's composer clears

#### Scenario: Disabled chat disables composers
- **WHEN** chat is disabled for everyone
- **THEN** every participant's composer is disabled with an explanation while already received messages remain visible, and re-enabling chat restores the composer

#### Scenario: Individually blocked participant has a read-only chat
- **WHEN** a participant is blocked from chat
- **THEN** their composer is disabled with a blocked explanation, messages from others still appear, and their send attempts are rejected by the server

#### Scenario: Late joiner starts with empty chat
- **WHEN** a participant is admitted after messages were already exchanged
- **THEN** their chat panel contains no prior messages

### Requirement: Waiting-for-approval screen
When the server replies `waiting`, the app SHALL show a waiting-for-approval screen naming the visitor, explaining that the host must admit them, with a Leave action and optional local preview, and no peer media, participant list, or chat. Admission SHALL switch to the session without reload; rejection SHALL stop local media and show the declined ended screen.

#### Scenario: Visitor waits for approval
- **WHEN** the server responds to a join with a waiting message
- **THEN** the visitor sees the waiting-for-approval screen with their display name and a Leave action, and no peer connections are created

#### Scenario: Waiting visitor is admitted
- **WHEN** a moderator admits the waiting visitor
- **THEN** the visitor's page switches to the admitted session and begins connecting to peers without a reload

#### Scenario: Waiting visitor leaves
- **WHEN** a waiting visitor selects Leave
- **THEN** the client sends a leave message, stops local media, and shows the ended screen

### Requirement: Ended screen reasons
After any session end, the app SHALL stop local media, close all peer links, and show a reason-specific ended screen. It SHALL cover voluntary leave and connection loss with Rejoin and Home; kick naming the moderator, host-ended meeting, and waiting rejection with Home only. The host's own meeting-ended screen SHALL say they ended it for everyone; Rejoin MUST NOT appear for kick, host-ended, or rejection.

#### Scenario: Participant leaves voluntarily
- **WHEN** a participant selects Leave during an admitted session
- **THEN** the ended screen shows "You left" with Rejoin and Home actions, and local camera and microphone tracks are stopped

#### Scenario: Participant is kicked
- **WHEN** a moderator removes a participant from the meeting
- **THEN** that participant's ended screen says they were removed, names the moderator, offers Home but not Rejoin, and local media is stopped

#### Scenario: Host ends the meeting
- **WHEN** the host ends the meeting for everyone
- **THEN** every participant's ended screen explains that the host ended the meeting, offers Home but not Rejoin, and the host's own screen says they ended it for everyone

#### Scenario: Waiting visitor is rejected
- **WHEN** a moderator rejects a visitor waiting for approval
- **THEN** the visitor's ended screen says their join request was declined, offers Home but not Rejoin, and local media is stopped

### Requirement: Leaving a call
A participant SHALL be able to leave the lobby, waiting-for-approval, or an active call. Leaving a session SHALL stop local media, close all peer links, send `leave`, release tracks, and show the ended screen; leaving the lobby SHALL return to the landing page without joining or sending a join request.

#### Scenario: Leaving during a call
- **WHEN** a participant selects the leave control during a call
- **THEN** local camera and microphone tracks are stopped, every peer connection is closed, the server notifies remaining participants and updates their room state, and the leaver sees the ended screen with rejoin and home options

#### Scenario: Rejoining after leaving
- **WHEN** a participant who left voluntarily rejoins the same room while it still exists
- **THEN** the participant enters the room again and reconnects with whoever is present

#### Scenario: Leaving from the lobby
- **WHEN** a visitor selects the leave control before joining
- **THEN** the visitor returns to the landing page and is not admitted to the room
