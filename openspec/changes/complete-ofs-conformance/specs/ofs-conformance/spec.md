## ADDED Requirements

### Requirement: Reproduce a shared source revision

An editable factory SHALL resolve shared components from approved Git sources and record the selected commit independently of a mutable branch.

#### Scenario: A registered source branch advances

- **WHEN** a new commit appears on an imported branch and the service restarts
- **THEN** the existing revision continues to use its recorded commit
- **AND** a successful explicit refresh can activate a validated revision referencing the new commit

### Requirement: Prepare authorized repository snapshots

A run SHALL resolve declared eager and required repositories to operator-approved projects before a worker accesses the checkout.

#### Scenario: Evaluate with multiple pinned repositories

- **WHEN** a benchmark task names multiple registered repositories and full commit IDs
- **THEN** every trial sees the corresponding pinned file contents
- **AND** secondary snapshots are available through read tools

### Requirement: Enforce hooks through delegation

The runtime SHALL enforce effective factory and worker hook rules before tool dispatch and restrict dynamic delegation to the effective allowed worker set.

#### Scenario: An allowed delegate requests a denied tool

- **WHEN** an authorized sibling receives work and requests a tool denied by an effective hook
- **THEN** the action does not execute
- **AND** the run trace records the denial and worker identity
