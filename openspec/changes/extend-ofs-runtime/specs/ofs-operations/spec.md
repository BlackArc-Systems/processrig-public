## ADDED Requirements

### Requirement: Load versioned factory resources

ProcessRig SHALL load supported OFS resources into the factory revision and validate cross-resource references before activation.

#### Scenario: Resolve worker-scoped resources

- **WHEN** a worker's local skill and a factory-wide skill have the same name
- **THEN** that worker receives the local skill and other workers retain the shared one
- **AND** tool descriptor files can reference only supported worker tools

### Requirement: Enforce execution policies

ProcessRig SHALL enforce declared approval, runner, protected path, and integration restrictions on the effective configuration.

#### Scenario: Reject an unavailable runner

- **WHEN** a workflow references a runner whose image is outside the host allowlist
- **THEN** the runtime rejects the run before any worker starts

#### Scenario: Protect source paths

- **WHEN** a worker attempts to write to or delete a protected repository path
- **THEN** the tool denies the action and records the failure in the run trace

### Requirement: Authenticate inbound automation events

ProcessRig SHALL authenticate configured webhook sources and deduplicate deliveries before starting matching automations.

#### Scenario: Replay a signed delivery

- **WHEN** a sender submits the same valid signed body again with a changed delivery header
- **THEN** ProcessRig creates no duplicate run
- **AND** the first accepted dispatch appears in the factory audit trail

### Requirement: Persist quality evaluation

ProcessRig SHALL evaluate completed output against declared scorer labels and persist benchmark trial outcomes for each selected configuration.

#### Scenario: Compare benchmark configurations

- **WHEN** an operator starts a suite with multiple configurations
- **THEN** each trial runs in an isolated workspace without delivery side effects
- **AND** the operator can inspect each recorded trial and its result in Evaluation
