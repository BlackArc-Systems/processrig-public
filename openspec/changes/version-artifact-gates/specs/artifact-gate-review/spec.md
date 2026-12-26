## ADDED Requirements

### Requirement: Edit an artifact before approval

ProcessRig SHALL let an operator edit text artifacts at a waiting gate and retain earlier versions.

#### Scenario: Save a revised draft

- **WHEN** the operator saves an edit against the latest draft
- **THEN** the gate stays pending and exposes the new revision
- **AND** an approval using an older gate instance is rejected

### Requirement: Request worker changes before advancing

ProcessRig SHALL accept feedback and keep the workflow at its current gate while a worker revises the draft.

#### Scenario: A worker returns a revised deliverable

- **WHEN** the worker completes the requested revision
- **THEN** the revised files are available for review with their earlier versions
- **AND** the operator must explicitly approve before the revised files enter the working copy
