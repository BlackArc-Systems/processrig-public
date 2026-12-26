## ADDED Requirements

### Requirement: Authenticated remote verification

The control plane SHALL support sending verification requests to a configured self-hosted runner, and the runner SHALL authenticate requests before executing project commands.

#### Scenario: Reject a request without credentials

- **WHEN** a request supplies missing or invalid runner credentials
- **THEN** the runner rejects it before starting a container

#### Scenario: Verify a current workspace snapshot

- **GIVEN** a thread is configured to use the remote runner
- **WHEN** Rivet requests verification after editing the workspace
- **THEN** the runner executes against a per-request snapshot that includes the current changes
- **AND** the control plane retains the outcome alongside the thread's other verification evidence

### Requirement: Isolated verification lifecycle

Each remote verification request SHALL use a disposable workspace and an isolated Docker execution environment.

#### Scenario: Discard temporary changes

- **WHEN** a verification command writes a file before exiting
- **THEN** the changes remain outside the control plane's workspace and are unavailable to subsequent verification requests
