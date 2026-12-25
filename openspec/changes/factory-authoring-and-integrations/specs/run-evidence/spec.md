## ADDED Requirements

### Requirement: Attribute run evidence

The workspace SHALL make persisted execution evidence available by stage and attribute model and tool activity where those measurements are recorded.

#### Scenario: Inspect activity across stages

- **GIVEN** a thread ran several stages using different configured providers or tools
- **WHEN** the operator opens its execution evidence
- **THEN** the workspace identifies which stage, worker, provider, and tool produced each applicable entry
- **AND** reported usage reflects the captured events
