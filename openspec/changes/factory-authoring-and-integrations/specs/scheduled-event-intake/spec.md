## ADDED Requirements

### Requirement: Calendar scheduling

The runtime SHALL support enabled automation schedules defined by a cron expression and a time zone.

#### Scenario: Dispatch a local calendar schedule

- **GIVEN** an automation has a valid calendar expression and explicit time zone
- **WHEN** the configured local calendar time arrives
- **THEN** the scheduler submits work to the automation's factory
- **AND** a repeat poll of the dispatch slot does not create another thread

### Requirement: Poll operator-configured event sources

The runtime SHALL support polling approved HTTP event feeds and read-only Jira JQL search results as automation sources.

#### Scenario: Dispatch a Jira issue

- **GIVEN** an automation binds a configured Jira source and its poll is due
- **WHEN** the source returns an issue matching the configured query
- **THEN** the runtime queues work with bounded issue context for the target factory

#### Scenario: Skip a previously dispatched event

- **GIVEN** an automation already queued work for an event from its source
- **WHEN** a later poll returns the same event identity
- **THEN** the runtime does not create a duplicate thread, including after a restart
