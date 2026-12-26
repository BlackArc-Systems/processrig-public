## ADDED Requirements

### Requirement: Self-hosted factory

The system SHALL serve the operator workspace and execute work using the configured local factory definition and persistent data directory.

#### Scenario: Start a demo factory

- **WHEN** an operator starts the service without a model endpoint
- **THEN** the workspace identifies demo mode and allows a scripted workflow to run

#### Scenario: Reopen a waiting thread

- **GIVEN** an existing thread is waiting for approval
- **WHEN** the service restarts with the same data directory
- **THEN** the operator can resume reviewing that same gate

### Requirement: Spec-driven handoff

The built-in coding workflow SHALL present the proposed OpenSpec artifacts for review and require operator approval before Rivet implements the change.

#### Scenario: Review before implementation

- **WHEN** Plumb finishes preparing a proposal, design, tasks and requirement delta
- **THEN** the operator can inspect the artifacts and approve or reject the plan

#### Scenario: Reject a plan

- **WHEN** the operator rejects the pending plan
- **THEN** the thread records the decision and implementation does not start

### Requirement: Role-based conversation

The workspace SHALL allow operators to select a worker or the full workflow and associate a request with a registered repository.

#### Scenario: Continue a standalone conversation

- **GIVEN** a standalone worker thread has completed a turn
- **WHEN** the operator submits a follow-up
- **THEN** that worker receives the earlier conversation and the follow-up in the same thread

### Requirement: Review execution results

The workspace SHALL present thread activity and let operators preview and download available Git patches.

#### Scenario: Review a completed change

- **GIVEN** a model-backed thread completed with workspace changes
- **WHEN** the operator opens its patch
- **THEN** the workspace displays the diff and offers the patch for download

#### Scenario: Run configured verification

- **GIVEN** an isolated verification image is configured
- **WHEN** a worker invokes its verification tool
- **THEN** the service runs the command in that image with networking disabled and records the outcome

### Requirement: Responsive workspace navigation and review

The workspace SHALL provide keyboard-operable navigation, theme selection, and responsive layouts for intake and review.

#### Scenario: Run a command from the keyboard

- **WHEN** an operator opens Quick Search and uses the arrow keys and Enter
- **THEN** the selected command, worker, or thread opens without requiring a pointer

#### Scenario: Review a pending approval

- **WHEN** an operator selects Review on a pending thread
- **THEN** the conversation opens and focus moves to the approval controls
- **AND** specification and patch previews open alongside the current thread

#### Scenario: Inspect the workspace on a narrow screen

- **WHEN** an operator opens the workspace on a small viewport
- **THEN** the composer and navigation fit the viewport and actions remain reachable
