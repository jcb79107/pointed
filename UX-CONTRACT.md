# Pointed interaction contract

- Select/Listbox: native HTML selects own keyboard, mobile picker, and popup behavior. Labels are explicit. TeamDefaultFields owns the four reusable workflow inputs.
- Forms: application validation uses Zod on the server and explicit client feedback. Busy controls prevent repeat submissions. Errors preserve input and use role=alert.
- Feedback: inline role=status for save/order feedback; errors use role=alert. Saved-to-Linear feedback is shown only after confirmed server success.
- Room access: LiveRoom clears the protected screen, closes its dialogs, stops polling, and disconnects its own realtime client on confirmed room-access denial or expired sign-in. It keeps the last saved screen during a temporary access-check outage with reconnecting feedback. Role-only action denial does not clear an otherwise accessible room. Server authorization remains authoritative; this does not erase previously downloaded data or force third-party clients offline.
- Dialogs: ConfirmDialog owns focus trapping, Escape, return focus, cancel, and destructive confirmation. Estimate conflict confirmation uses its primary variant.
- Reordering: DndKit pointer and keyboard sensors plus Move up/down buttons. Server validates the complete queue membership before saving.
- Theme and typography: DESIGN.md maps to src/app/globals.css tokens. Native select geometry is intentionally platform-owned. Appearance is personal and automatically saved; team defaults require explicit save.
- Intake: current/next/+2/+3/no-cycle is a shared team default, scoped by workspace and Linear team. All unestimated non-completed/non-canceled prepared issues are loaded. A draft pins the resolved cycle ID and dates; refresh does not advance it. Changing source requires an explicit load. Reload replaces the draft only after successful reads and confirmation.
- Agenda: reordering/removal affects only Pointed. Reading another ticket never advances the shared session or permits a vote on the wrong ticket. Mobile retains agenda access and individual revealed votes.
- Settings: any accessible Linear team member can edit shared defaults. Existing sessions keep their copied defaults. Explicit unsaved state and leave confirmation protect edits. Appearance remains per-device.
- Tests: tests/e2e covers isolated browser contexts; tests/ui-fixture.mjs renders real components with synthetic data without credentials. PostgreSQL tests use disposable PGlite. Live OAuth, external writes, and multi-user network behavior require a separate authorized integration smoke test.

## Canonical UI Map

| Capability | Canonical owner | Source of truth | Allowed variants | Verification |
| --- | --- | --- | --- | --- |
| Select/Listbox | Native HTML select; TeamDefaultFields for workflow choices | TeamDefaults schema and DESIGN.md | team defaults, session override, agenda navigation | cycle-preview browser tests and manual popup inspection |
| Form | Component form handlers plus server Zod schemas | API contracts | create, edit | persistence tests and failure-path browser tests |

- Demo role changes preserve session progress and votes; participant practice can continue through the queue and links to creating a real session.
- The Team popover in the room bar exposes participant names and pending/voted states at every width below the three-pane layout; facilitators change roles there via Roles. Completed sessions expose read-only participant information.
- Feedback attachments and recording are optional details. Recording instructions and consent precede recording; nothing uploads before Send. Collapsing optional details does not discard inputs.
- Preparation overrides are labeled Cycle, team defaults Default cycle. Team-default save lives with its section; other settings retain their independent persistence behavior.
