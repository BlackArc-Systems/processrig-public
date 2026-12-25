## ADDED Requirements

### Requirement: Manage multiple factory definitions

An operator SHALL be able to manage independent factories from the workspace and save validated local Open Factory Spec definitions as durable revisions.

#### Scenario: Create a factory for a different workflow

- **GIVEN** the operator has access to an existing factory
- **WHEN** the operator creates a second factory with its own definition
- **THEN** each factory presents its own workflow and configuration in the workspace

#### Scenario: Save definition edits

- **WHEN** the operator saves a valid change to a manifest, prompt, or local skill
- **THEN** the workspace records a new factory revision and uses that revision for new work

#### Scenario: Reject an invalid definition

- **WHEN** the operator attempts to save an invalid change
- **THEN** the workspace reports the validation failure and retains the active revision

### Requirement: Pin the factory revision for a thread

A thread SHALL retain its factory identity and accepted definition revision throughout execution.

#### Scenario: Change a factory while approval is pending

- **GIVEN** a thread is waiting for an operator decision
- **WHEN** the operator updates that factory and then approves the existing thread
- **THEN** the existing thread continues with the revision it started with
- **AND** new threads use the active revision
