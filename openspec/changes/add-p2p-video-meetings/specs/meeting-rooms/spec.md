# Spec Delta

## Purpose

Lets visitors start a meeting room with host authority, share its link, join as named guests without a fixed participant cap by default, pass through an optional waiting room or locked door, and rely on predictable host continuity and room expiry.

## ADDED Requirements

### Requirement: Start a new meeting
The landing page SHALL provide a "New meeting" action that creates a room with a random, unguessable identifier and navigates the visitor to that room's page at `/room/<roomId>`. The server SHALL return a secret host token with the creation response, and room identifiers MUST contain at least 128 bits of randomness and MUST NOT be sequential or derived from other room identifiers.

#### Scenario: Visitor starts a new meeting
- **WHEN** a visitor selects the "New meeting" action on the landing page
- **THEN** the system creates a room, stores the room's host token for the creator's browser tab, and opens the room page at `/room/<roomId>`

#### Scenario: Identifiers are not sequential
- **WHEN** two new meetings are created one after another
- **THEN** the two room identifiers are unrelated random values of at least 20 URL-safe characters and the two host tokens are unrelated random secrets

### Requirement: Room defaults
A newly created room SHALL start unlocked, with chat enabled, with the waiting room disabled, and with no fixed participant cap unless the server operator configured one. The room's settings MUST be visible in room state to admitted participants and MUST be changeable only through authorized moderation commands.

#### Scenario: New room starts with defaults
- **WHEN** a room is created and the host joins
- **THEN** the room state reports the meeting as unlocked, chat enabled, the waiting room disabled, and participants join immediately without approval

### Requirement: Host authority and host token
The creator SHALL receive the room's host token from room creation, and joining with that valid token SHALL be the only way to claim the host role. Room lookup and room state MUST NOT expose the host token, and role values claimed by clients in signaling messages MUST be ignored. The creator's browser tab SHALL retain the token across a refresh in that tab, while a shared link opened elsewhere carries no token and joins as a guest.

#### Scenario: Creator joins as host
- **WHEN** the creator opens the newly created room with the stored host token and submits a display name
- **THEN** the server admits the creator with the `host` role

#### Scenario: Guest joins without host authority
- **WHEN** a visitor opens the shared room link without the host token and joins
- **THEN** the server admits the visitor with the `participant` role and does not grant host authority

#### Scenario: Host token is not leaked
- **WHEN** any visitor reads the room lookup response or receives a room state snapshot
- **THEN** the response and snapshot do not contain the host token

### Requirement: Share the room link
The room page SHALL show the room's join link together with a copy control before joining and while waiting alone or with an empty participant list. Activating the copy control SHALL place the absolute link ending in `/room/<roomId>` on the clipboard and confirm success, or report that copying failed.

#### Scenario: Creator copies the link from the room page
- **WHEN** a visitor on the room page activates the copy-link control
- **THEN** the clipboard contains the absolute URL ending in `/room/<roomId>` and the page confirms the link was copied

#### Scenario: Recipient opens the shared link
- **WHEN** a recipient opens a copied room link in a browser
- **THEN** the room page for that room ID loads instead of the landing page

### Requirement: Join from the landing page
The landing page SHALL let a visitor join an existing meeting by pasting a room link or entering a room code (the room ID). A recognized link or code SHALL navigate to that room page; input that cannot be interpreted as either SHALL show a validation message and keep the visitor on the landing page.

#### Scenario: Visitor pastes a room link
- **WHEN** a visitor pastes a valid `/room/<roomId>` link into the join input and submits it
- **THEN** the app navigates to that room page

#### Scenario: Visitor enters a room code
- **WHEN** a visitor enters a valid room ID without a full URL and submits it
- **THEN** the app navigates to `/room/<roomId>` for that room ID

#### Scenario: Visitor enters an unrecognized value
- **WHEN** a visitor submits input that is neither a room link nor a room code
- **THEN** the landing page shows a validation message and does not navigate

### Requirement: Choose a display name before joining
A visitor on a room page who has not yet joined SHALL enter a display name before joining. The name MUST be trimmed and between 1 and 40 characters after trimming, and SHALL be shown to every other participant in the room. A blank or over-long name MUST be rejected with a validation message without sending a join request.

#### Scenario: Visitor joins with a valid name
- **WHEN** a visitor enters `  Ada  ` and submits the join form
- **THEN** the visitor joins under the display name `Ada` and the other participants see `Ada` as their label

#### Scenario: Blank name is rejected
- **WHEN** a visitor submits only whitespace as the display name
- **THEN** the room page shows a validation message and the visitor is not joined

#### Scenario: Over-long name is rejected
- **WHEN** a visitor submits a display name longer than 40 characters
- **THEN** the room page shows a validation message and the visitor is not joined

### Requirement: No fixed participant capacity by default
The server SHALL NOT impose a fixed participant cap on a room by default; named guests MUST remain admissible while the room is unlocked and not gated by the waiting room. An operator MAY configure an optional capacity limit; when reached, further joins MUST be rejected as full without disturbing admitted participants, and a freed slot MUST be reusable.

#### Scenario: More than two participants are admitted without a configured cap
- **WHEN** three or more visitors with valid names join the same unlocked room under the default configuration
- **THEN** all of them are admitted, each receives a snapshot containing every admitted participant, and no visitor receives a "Meeting is full" rejection

#### Scenario: Optional configured cap rejects the next visitor
- **WHEN** an operator configured a capacity limit and the room already has that many admitted participants, and another visitor tries to join without a valid host token
- **THEN** the visitor sees a "Meeting is full" message and the admitted participants' call is unaffected

#### Scenario: Freed slot can be taken when an optional cap is configured
- **WHEN** a configured room is full and one admitted participant leaves
- **THEN** a later visitor can be admitted into the freed slot

### Requirement: Optional waiting room admission
The room SHALL support a waiting room, disabled by default, toggled only by hosts or co-hosts. While enabled, visitors without a valid host token SHALL wait without media or participant access until a moderator admits or rejects them. Disabling the waiting room SHALL auto-admit waiters in arrival order unless the optional capacity fills. Waiters MAY leave, and a valid host token SHALL bypass the waiting room.

#### Scenario: Waiting room is disabled by default
- **WHEN** a guest joins a newly created room before anyone enables the waiting room
- **THEN** the guest is admitted immediately without waiting for approval

#### Scenario: Guest waits while the waiting room is enabled
- **WHEN** the waiting room is enabled and a guest without a host token asks to join
- **THEN** the guest is placed on the waiting list and sees a waiting-for-approval screen, and admitted participants do not see the guest as a connected participant

#### Scenario: Moderator admits a waiting visitor
- **WHEN** a host or co-host admits a visitor from the waiting list
- **THEN** that visitor receives the admitted room snapshot, appears in every admitted participant's participant list, and can begin connecting media

#### Scenario: Moderator rejects a waiting visitor
- **WHEN** a host or co-host rejects a visitor from the waiting list
- **THEN** the visitor is removed from the waiting list, sees that their join request was declined, and is disconnected

#### Scenario: Disabling the waiting room auto-admits waiting visitors
- **WHEN** the waiting room is enabled with visitors waiting and a host or co-host disables it while the room is locked
- **THEN** all waiting visitors are admitted in arrival order unless the optional capacity fills, in which case the remaining visitor is rejected as full

#### Scenario: Waiting visitor leaves before a decision
- **WHEN** a waiting visitor selects Leave or closes the connection before being admitted or rejected
- **THEN** the visitor is removed from the waiting list and moderators see the updated list

#### Scenario: Host token bypasses the waiting room
- **WHEN** a visitor presenting the room's valid host token joins while the waiting room is enabled
- **THEN** the visitor is admitted immediately without being placed on the waiting list

### Requirement: Lock meeting
The host or a co-host SHALL be able to lock and unlock the meeting. While locked, a join request without a valid host token MUST be rejected with a locked-meeting notice and MUST NOT change admitted participants, waiting visitors, or active media. A valid host token SHALL still be admitted while locked, admitted participants SHALL remain unaffected, and unlocking SHALL allow ordinary joins again.

#### Scenario: Guest is locked out
- **WHEN** the meeting is locked and a guest without a host token tries to join
- **THEN** the guest sees a "Meeting is locked" notice and the admitted participants' call is unaffected

#### Scenario: Host token still enters a locked room
- **WHEN** the meeting is locked and a visitor presenting the valid host token joins
- **THEN** the visitor is admitted as host

#### Scenario: Unlocking allows a guest to join
- **WHEN** the meeting is unlocked and a guest without a host token joins
- **THEN** the guest is admitted (or placed in the waiting room if it is enabled)

### Requirement: Unavailable rooms
A room page or join attempt for a room ID that does not exist, has expired, or was ended by the host SHALL show a "Meeting not found" state explaining that the meeting is unavailable, with actions to return to the landing page or start a new meeting. No name entry SHALL be accepted and no call SHALL be attempted for that room.

#### Scenario: Visitor opens an unknown room link
- **WHEN** a visitor opens `/room/<unknownId>` that has never existed
- **THEN** the page shows "Meeting not found" with a way back to the landing page and does not offer to join

#### Scenario: Visitor opens an expired room link
- **WHEN** a visitor opens a room link after the room's grace period has elapsed
- **THEN** the page shows "Meeting not found" and does not offer to join

#### Scenario: Visitor opens a link to an ended meeting
- **WHEN** a visitor opens a room link after the host ended the meeting for everyone
- **THEN** the page shows "Meeting not found" and does not offer to join

### Requirement: Room lifecycle and grace period
A room SHALL exist until ten minutes after it last had an admitted participant connected; waiting visitors do not keep it alive. Expiry SHALL permanently remove the room and release any waiting visitors as not-found. Ending the meeting SHALL delete the room immediately. Joining during the grace period SHALL be treated as a normal join.

#### Scenario: Refresh during the grace period
- **WHEN** a participant reloads the room page while other admitted participants remain connected
- **THEN** the reloading participant can rejoin the same room and reconnect with the remaining participants

#### Scenario: Everyone leaves and one returns quickly
- **WHEN** the last admitted participant disconnects and someone opens the link within ten minutes
- **THEN** the room still exists and the visitor can join

#### Scenario: Room expires after the grace period
- **WHEN** ten minutes pass with no admitted participants connected after the last one disconnected
- **THEN** the room is removed and later visits to its link show "Meeting not found"

#### Scenario: Room nobody joins expires
- **WHEN** a room is created and nobody joins for ten minutes
- **THEN** the room is removed and its link shows "Meeting not found"

#### Scenario: Waiting visitors are released when the room expires
- **WHEN** a room has no admitted participants and expires while visitors are still waiting
- **THEN** each waiting visitor is disconnected and shown that the meeting was not found

### Requirement: Host continuity
Whenever a room has admitted participants, exactly one SHALL be host. If the host leaves, the earliest-admitted co-host, else earliest-admitted participant, SHALL become host. A valid host token SHALL reclaim host from any current host, demoting that host to co-host. Admission into a room with no host SHALL promote the earliest-admitted participant.

#### Scenario: Host disconnects and a co-host takes over
- **WHEN** the host leaves or disconnects while at least one co-host and other participants remain
- **THEN** the earliest-admitted co-host becomes host and every remaining participant receives the updated room state

#### Scenario: Host disconnects with no co-host present
- **WHEN** the host leaves or disconnects while regular participants remain and no co-host exists
- **THEN** the earliest-admitted participant becomes host and every remaining participant receives the updated room state

#### Scenario: Original host rejoins with the token
- **WHEN** the original host returns with the valid host token while another participant currently holds the host role
- **THEN** the returning creator becomes host, the previous host becomes a co-host, and exactly one host remains

#### Scenario: Guest joins a room with no host
- **WHEN** a guest is admitted into a room that has no admitted host
- **THEN** the earliest-admitted participant in the room becomes host so moderation remains available
