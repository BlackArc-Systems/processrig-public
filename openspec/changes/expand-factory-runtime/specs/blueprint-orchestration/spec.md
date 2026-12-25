## ADDED Requirements

### Requirement: Scoped blueprint transitions

The runtime SHALL validate local transition targets and execute leaf and nested stages within their declared scopes.

#### Scenario: Complete a nested stage

- **GIVEN** a parent stage enters a nested scope at its declared start
- **WHEN** the active stage reaches the end of the nested scope
- **THEN** execution continues using the parent stage's transition

#### Scenario: Reject an invalid route

- **WHEN** a local transition targets a missing stage or a stage outside the permitted scope
- **THEN** factory validation reports the invalid target before work starts

### Requirement: Semantic blueprint decisions

The runtime SHALL evaluate configured conditional transitions and gates against the current stage context, preserve the selected decision in the activity record, and use predictable decisions in demo mode.

#### Scenario: Present a matching gate

- **WHEN** the stage context satisfies a gate condition
- **THEN** the thread pauses for the operator's response before proceeding

#### Scenario: Skip an unmatched gate

- **WHEN** a gate condition evaluates as false
- **THEN** the runtime records the result and continues with the next applicable gate or transition

#### Scenario: Repeat a demo blueprint

- **WHEN** the operator runs the same blueprint twice in demo mode with the same inputs and decisions
- **THEN** the workflow makes the same conditional choices

### Requirement: Bounded workflow execution

The runtime SHALL bound stage execution so that a looping blueprint eventually releases its worker slot.

#### Scenario: Reach the workflow execution limit

- **WHEN** stage revisits exhaust the permitted execution budget
- **THEN** the thread stops and records the reason
