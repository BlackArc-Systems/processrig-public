## Why

An approval gate needs a way to correct a draft without ending the thread. Operators also need to inspect previously reviewed content and approve a specific version.

## What Changes

- Capture text deliverables and pending OpenSpec documents at the gate.
- Allow operators to save a new file revision or request worker changes with feedback.
- Keep the run paused after a revision and record the version accepted at approval.
- Expose version history and preview completed text deliverables.

## Capabilities

### New Capabilities

- `artifact-gate-review`: versioned review, worker revision requests, and approval of the selected draft.

## Impact

Updates thread review state, artifact APIs, run traces, and the thread workspace. Existing approved OpenSpec packages remain protected from later worker edits.
