## ADDED Requirements

### Requirement: Operator-controlled GitHub delivery

The runtime SHALL allow an operator to create a draft GitHub pull request for a completed, approved workflow thread with changes when its registered project has GitHub delivery configured.

#### Scenario: Publish a completed change

- **GIVEN** the thread has a patch and its registered project has a GitHub destination
- **WHEN** the operator requests delivery
- **THEN** the runtime publishes the change to the configured destination and exposes the pull request URL on the thread

#### Scenario: Leave unregistered destinations unavailable

- **WHEN** the completed thread belongs to a project without GitHub delivery configuration
- **THEN** the runtime prevents publishing it through the GitHub delivery action

#### Scenario: Keep the patch after a publishing failure

- **WHEN** GitHub delivery fails
- **THEN** the runtime reports the failure and keeps the completed thread's patch available for review

### Requirement: Explicit automatic delivery

The runtime SHALL only publish automatically when the project's GitHub destination is configured and the thread's factory revision enables automatic delivery.

#### Scenario: Queue an approved change for automatic delivery

- **GIVEN** a factory enables automatic delivery and the thread's project has a GitHub destination
- **WHEN** an approved workflow completes with a patch
- **THEN** the runtime queues the draft pull request for delivery
