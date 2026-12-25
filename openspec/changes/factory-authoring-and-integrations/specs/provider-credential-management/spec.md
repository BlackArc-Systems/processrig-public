## ADDED Requirements

### Requirement: Manage integration credentials from settings

The control plane SHALL let an authorized operator manage credentials for Composio and GitHub delivery from instance settings.

#### Scenario: Set credentials for approved workflows

- **WHEN** an operator saves a Composio key or a GitHub token and destinations for registered projects
- **THEN** the runtime applies those settings to the configured integrations
- **AND** it stores the secret in the encrypted vault and returns only public configuration and credential status

#### Scenario: Remove a managed override

- **WHEN** the operator removes a managed credential
- **THEN** the integration falls back to its environment credential when configured

### Requirement: Manage provider credentials with an approved endpoint

The workspace SHALL let an operator create a provider connection from a built-in or server-configured endpoint template and replace or remove its API key.

#### Scenario: Add a managed connection

- **GIVEN** the host registered a provider endpoint template
- **WHEN** the operator creates a named connection and supplies its provider key
- **THEN** the connection is available to model discovery and worker assignment

#### Scenario: Connect a provider on a clean install

- **GIVEN** the instance has no configured model provider
- **WHEN** an operator saves a key for a built-in OpenAI, Anthropic, or Gemini endpoint
- **THEN** new work can use that connection without restarting the control plane
- **AND** existing demo threads retain their recorded runtime mode

#### Scenario: Attempt to supply an endpoint from the browser

- **WHEN** a connection request supplies an endpoint outside the approved template
- **THEN** the server rejects the request

### Requirement: Keep managed provider keys private and recoverable

The runtime SHALL persist managed provider credentials using the control plane's encrypted vault and omit raw values from operator-facing API responses.

#### Scenario: Replace a key

- **WHEN** an operator replaces a managed connection's key and restarts the control plane
- **THEN** the connection uses the replacement key for provider requests
- **AND** the operator can view connection status without retrieving the stored key

### Requirement: Use a host-provisioned ChatGPT plan credential

The runtime SHALL accept an externally authorized Sign in with ChatGPT access token from the configured server environment and use it through the public OpenAI Responses API for eligible inference.

#### Scenario: Run an assigned plan model

- **GIVEN** an eligible account has authorized plan inference and supplies its access token to the server
- **WHEN** a worker invokes an available model through the plan profile
- **THEN** the runtime completes inference through the public Responses API using the server-held token
