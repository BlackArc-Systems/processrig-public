## ADDED Requirements

### Requirement: Factory lifecycle events can start child runs

ProcessRig SHALL match enabled lifecycle automations against runtime event metadata and create a linked child run with its target factory's normal execution controls.

#### Scenario: Match a stage completion

- **WHEN** a stage completes and its workflow and stage match an enabled lifecycle hook
- **THEN** ProcessRig records the dispatch and creates one linked child run for that hook occurrence

#### Scenario: A hook is edited while a run is active

- **WHEN** the operator updates the source rule after a run is queued
- **THEN** the active run continues using the hook rule from its pinned factory definition

### Requirement: Required child runs hold the parent at supported checkpoints

ProcessRig SHALL persist a required hook's wait state independently of worker capacity and release the checkpoint only when all required children complete successfully.

#### Scenario: A child needs an approval and the server restarts

- **WHEN** a required child is waiting for an operator and ProcessRig restarts
- **THEN** the parent remains paused, the existing child stays linked, and approval can complete the child and release the parent

#### Scenario: A required child is rejected

- **WHEN** an operator rejects a required child's run
- **THEN** ProcessRig records a hook failure in the parent run and does not continue its workflow
