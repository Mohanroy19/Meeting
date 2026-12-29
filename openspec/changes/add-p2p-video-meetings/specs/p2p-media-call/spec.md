# Spec Delta

## Purpose

Delivers the in-browser call experience: local preview before joining, direct encrypted audio and video between two participants, visible microphone and camera state, clear connection feedback, and a clean exit.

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
When joining, the app SHALL first request camera and microphone together. If that fails it MUST retry with microphone only, and if that also fails it SHALL still join in receive-only mode. In any reduced mode the participant SHALL see a notice naming the unavailable devices, and toggles for devices that were not acquired SHALL be disabled.

#### Scenario: Camera and microphone are available
- **WHEN** a visitor with working camera and microphone joins
- **THEN** the participant publishes both audio and video to the call

#### Scenario: Camera unavailable but microphone available
- **WHEN** the combined request fails but a microphone-only request succeeds
- **THEN** the participant joins publishing audio only, sees a camera-off placeholder and a notice, and the other participant hears audio and sees the camera-off placeholder

#### Scenario: Both devices unavailable
- **WHEN** both the combined request and the microphone-only retry fail
- **THEN** the participant still joins in receive-only mode, sees a notice about the unavailable devices, and the other participant sees muted and camera-off indicators for them

### Requirement: Automatic peer-to-peer media connection
When a second participant joins a room, the app SHALL automatically establish a direct encrypted WebRTC audio/video connection between the two browsers without further user action, using configured STUN servers and any TURN servers supplied to the app. Once connected, each participant SHALL see the other's video when the other publishes video and hear the other's audio when the other publishes audio.

#### Scenario: Two participants connect automatically
- **WHEN** two participants have joined the same room
- **THEN** both browsers transition to a connected state, each shows the other's video tile with live frames, and each plays the other's audio

#### Scenario: Connection uses TURN when supplied and direct paths fail
- **WHEN** TURN servers are configured and the network blocks a direct path between the browsers
- **THEN** the call still connects through the TURN relay without additional user action

### Requirement: Waiting state and peer presence
While alone in a room, the participant SHALL see a waiting state showing the room's shareable link and copy control alongside their local preview. When the second participant joins, the page SHALL switch to the two-participant call layout without a reload. When the other participant leaves or disconnects, the remaining participant SHALL return to the waiting state with a notice that the other participant left, and the old media connection SHALL be closed so a later visitor can connect cleanly.

#### Scenario: Alone in the room
- **WHEN** a participant joins an empty room
- **THEN** the room page shows a waiting state with the room link, a copy control, and the participant's local preview

#### Scenario: Second participant joins
- **WHEN** the second participant joins the room
- **THEN** both participants switch to the call layout and display the other participant's tile without reloading the page

#### Scenario: The other participant leaves
- **WHEN** the other participant leaves or disconnects
- **THEN** the remaining participant sees a notice that the other participant left and the waiting state with the room link again

#### Scenario: A new participant joins after the previous one left
- **WHEN** a new visitor joins the room after the previous peer left
- **THEN** a fresh connection is established between the remaining participant and the new visitor

### Requirement: Microphone and camera toggles
During a call, each participant SHALL be able to turn their microphone and camera off and on independently without dropping the connection. Turning the microphone off SHALL stop outgoing audio, turning the camera off SHALL stop outgoing video, the participant's own tile SHALL reflect the state, and the other participant SHALL see a muted and/or camera-off indicator for them. Each control SHALL expose an accessible name and its current on/off state.

#### Scenario: Microphone is muted and unmuted
- **WHEN** a participant turns their microphone off during a call
- **THEN** the other participant stops hearing them and sees a muted indicator, the call stays connected, and turning the microphone back on restores audio and clears the indicator

#### Scenario: Camera is turned off and on
- **WHEN** a participant turns their camera off during a call
- **THEN** both the local and remote tiles show a camera-off placeholder for that participant while the call stays connected, and turning the camera back on restores live video

### Requirement: Connection status and recovery
The call UI SHALL show a connecting status while the peer connection is being established and a connected status once media can flow. If the connection is interrupted or fails, the app SHALL attempt automatic recovery and, if recovery does not succeed within 15 seconds, SHALL show a connection-lost notice offering a retry action and a leave action. Retrying SHALL attempt to re-establish the session, and a successful retry SHALL resume media without reloading the page.

#### Scenario: Connecting changes to connected
- **WHEN** the peer connection is being established and then succeeds
- **THEN** the UI shows a connecting status followed by a connected status

#### Scenario: Transient interruption recovers automatically
- **WHEN** the peer connection is briefly interrupted and automatic recovery succeeds
- **THEN** media resumes and no persistent connection-lost notice is shown

#### Scenario: Unrecoverable failure offers retry
- **WHEN** automatic recovery does not succeed within 15 seconds
- **THEN** the participant sees a connection-lost notice with retry and leave actions, and choosing retry re-establishes the session without a page reload

### Requirement: Leaving a call
A participant SHALL be able to leave the lobby or an active call at any time. Leaving an active call SHALL stop publishing local media, close the peer connection, release camera and microphone tracks so device indicators turn off, notify the other participant, and show an ended screen offering to rejoin the same room or return to the landing page. Leaving from the lobby SHALL return the visitor to the landing page without joining.

#### Scenario: Leaving during a call
- **WHEN** a participant selects the leave control during a call
- **THEN** local camera and microphone tracks are stopped, the other participant is notified and returns to the waiting state, and the leaver sees an ended screen with rejoin and home options

#### Scenario: Rejoining after leaving
- **WHEN** a participant who left rejoins the same room while it still exists
- **THEN** the participant enters the room again and reconnects with whoever is present

#### Scenario: Leaving from the lobby
- **WHEN** a visitor selects the leave control before joining
- **THEN** the visitor returns to the landing page and is not admitted to the room
