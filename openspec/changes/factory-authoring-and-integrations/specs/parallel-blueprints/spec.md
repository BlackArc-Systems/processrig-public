## ADDED Requirements

### Requirement: Execute a parallel nested scope

The runtime SHALL support a valid parallel nested scope in a local blueprint and give its branches separate workspaces based on a common input.

#### Scenario: Join independent stage changes

- **GIVEN** a parallel scope contains eligible branches that change different files
- **WHEN** all branches successfully complete
- **THEN** the runtime joins their work and continues through the enclosing blueprint

#### Scenario: Run a stage with dependencies

- **GIVEN** a parallel stage declares a dependency on an earlier sibling
- **WHEN** the prerequisite succeeds and its changes join the scope
- **THEN** the dependent stage starts with the joined workspace

#### Scenario: Detect conflicting branch changes

- **GIVEN** two parallel branches change the same workspace path incompatibly
- **WHEN** the runtime evaluates the join
- **THEN** it reports the conflicting path and does not silently overwrite either branch

#### Scenario: A branch fails before the join

- **WHEN** a parallel branch fails
- **THEN** the runtime reports the failure and does not advance a partially joined scope
