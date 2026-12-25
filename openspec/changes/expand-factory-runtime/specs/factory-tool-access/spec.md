## ADDED Requirements

### Requirement: Factory-scoped tool access

The runtime SHALL apply the selected factory's tool allowlist to worker tool calls.

#### Scenario: Restrict a tool in one factory

- **GIVEN** two factories permit different tools
- **WHEN** the same worker runs in each factory
- **THEN** each run can use only the tools permitted by its factory and worker configuration

### Requirement: Factory-scoped Composio access

The runtime SHALL make Composio connections available to workers only through the selected factory's configured allowlist.

#### Scenario: Use an approved connection

- **GIVEN** a factory permits a Composio action on a configured connection
- **WHEN** a worker in that factory invokes the action
- **THEN** the runtime uses the approved connection and records the outcome in the thread

#### Scenario: Refuse an unapproved connection

- **WHEN** a worker requests a connection or action outside its factory allowlist
- **THEN** the runtime refuses the call

### Requirement: Factory-scoped HTTP tools

The runtime SHALL expose an operator-registered HTTP tool only to factories that bind its identifier. It SHALL validate arguments against the configured schema and send them to the fixed endpoint using server-held credentials.

#### Scenario: Execute a bound HTTP tool

- **GIVEN** a factory binds a registered HTTP tool
- **WHEN** its worker supplies valid arguments
- **THEN** the runtime sends the arguments to the configured endpoint and makes the result available to the worker

#### Scenario: Refuse invalid arguments before dispatch

- **WHEN** a worker supplies arguments that do not match the schema
- **THEN** the runtime returns a tool error without contacting the endpoint

### Requirement: Factory-scoped project selection

A factory SHALL only accept registered projects permitted by its project allowlist when one is configured.

#### Scenario: Restrict project intake

- **WHEN** a request selects a registered project outside the factory's configured allowlist
- **THEN** the runtime rejects the project selection
