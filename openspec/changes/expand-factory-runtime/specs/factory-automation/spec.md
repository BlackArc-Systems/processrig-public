## ADDED Requirements

### Requirement: Scheduled factory intake

The runtime SHALL support simple scheduled intake for configured factories and create work through the same durable thread workflow as manual intake.

#### Scenario: Run scheduled factory work

- **GIVEN** an operator configured and enabled a schedule for a factory
- **WHEN** the schedule is due
- **THEN** the runtime starts a thread for the configured request in that factory

### Requirement: Authenticated trigger intake

The runtime SHALL authenticate external trigger requests and associate accepted work with the configured factory.

#### Scenario: Accept an authenticated trigger

- **GIVEN** an enabled trigger identifies a factory
- **WHEN** an authorized caller submits a valid request
- **THEN** the system queues a thread in the target factory and returns its identity

#### Scenario: Reject an unauthorized trigger

- **WHEN** a trigger request supplies missing or invalid credentials
- **THEN** the system rejects it without creating a thread
