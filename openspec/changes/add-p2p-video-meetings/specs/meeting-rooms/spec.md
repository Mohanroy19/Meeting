# Spec Delta

## Purpose

Lets visitors start a meeting room, share its link, and join as named guests under a two-participant limit, with predictable room expiry and clear errors for rooms that are missing, expired, or full.

## ADDED Requirements

### Requirement: Start a new meeting
The landing page SHALL provide a "New meeting" action that creates a room with a random, unguessable identifier and navigates the visitor to that room's page at `/room/<roomId>`. Room identifiers MUST contain at least 128 bits of randomness and MUST NOT be sequential or derived from other room identifiers.

#### Scenario: Visitor starts a new meeting
- **WHEN** a visitor selects the "New meeting" action on the landing page
- **THEN** the system creates a room and opens the room page at `/room/<roomId>`

#### Scenario: Identifiers are not sequential
- **WHEN** two new meetings are created one after another
- **THEN** the two room identifiers are unrelated random values of at least 20 URL-safe characters

### Requirement: Share the room link
The room page SHALL show the room's join link together with a copy control before joining and while waiting for another participant. Activating the copy control SHALL place the absolute link ending in `/room/<roomId>` on the clipboard and confirm success, or report that copying failed.

#### Scenario: Creator copies the link from the waiting lobby
- **WHEN** a participant on the room page activates the copy-link control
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
A visitor on a room page who has not yet joined SHALL enter a display name before joining. The name MUST be trimmed and between 1 and 40 characters after trimming, and SHALL be shown to the other participant. A blank or over-long name MUST be rejected with a validation message without sending a join request.

#### Scenario: Visitor joins with a valid name
- **WHEN** a visitor enters `  Ada  ` and submits the join form
- **THEN** the visitor joins under the display name `Ada` and the other participant sees `Ada` as their label

#### Scenario: Blank name is rejected
- **WHEN** a visitor submits only whitespace as the display name
- **THEN** the room page shows a validation message and the visitor is not joined

#### Scenario: Over-long name is rejected
- **WHEN** a visitor submits a display name longer than 40 characters
- **THEN** the room page shows a validation message and the visitor is not joined

### Requirement: Two-participant room capacity
A room SHALL admit at most two connected participants. A join attempt while two participants are connected MUST be rejected with a "Meeting is full" message and MUST NOT notify, interrupt, or alter the active call; the rejected visitor SHALL be offered a way back to the landing page. Once a participant leaves and the room has a free slot, a new visitor SHALL be able to join.

#### Scenario: Third visitor is rejected
- **WHEN** two participants are connected in a room and a third visitor tries to join
- **THEN** the third visitor sees a "Meeting is full" message and the active participants' call is unaffected

#### Scenario: Freed slot can be taken
- **WHEN** one of two connected participants leaves and a new visitor joins the same room
- **THEN** the new visitor is admitted and connects to the remaining participant

### Requirement: Unavailable rooms
A room page or join attempt for a room ID that does not exist or has expired SHALL show a "Meeting not found" state explaining that the meeting is unavailable, with actions to return to the landing page or start a new meeting. No name entry SHALL be accepted and no call SHALL be attempted for that room.

#### Scenario: Visitor opens an unknown room link
- **WHEN** a visitor opens `/room/<unknownId>` that has never existed
- **THEN** the page shows "Meeting not found" with a way back to the landing page and does not offer to join

#### Scenario: Visitor opens an expired room link
- **WHEN** a visitor opens a room link after the room's grace period has elapsed
- **THEN** the page shows "Meeting not found" and does not offer to join

### Requirement: Room lifecycle and grace period
A room SHALL exist from creation until ten minutes after it last had a connected participant. While at least one participant is connected the room MUST NOT expire. After the last participant disconnects, or ten minutes after creation if nobody ever joined, the room SHALL expire and be permanently removed, and its link SHALL then report "Meeting not found". Joining during the grace period SHALL be treated as a normal join with a free slot.

#### Scenario: Refresh during the grace period
- **WHEN** a participant reloads the room page while the other participant remains connected
- **THEN** the reloading participant can rejoin the same room and the call resumes

#### Scenario: Both participants leave and one returns quickly
- **WHEN** the last participant disconnects and someone opens the link within ten minutes
- **THEN** the room still exists and the visitor can join

#### Scenario: Room expires after the grace period
- **WHEN** ten minutes pass with no connected participants after the last one disconnected
- **THEN** the room is removed and later visits to its link show "Meeting not found"

#### Scenario: Room nobody joins expires
- **WHEN** a room is created and nobody joins for ten minutes
- **THEN** the room is removed and its link shows "Meeting not found"
