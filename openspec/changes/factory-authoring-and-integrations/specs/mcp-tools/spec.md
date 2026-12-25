## ADDED Requirements

### Requirement: Bind approved MCP tools

The runtime SHALL support factory bindings to approved tools on host-configured MCP Streamable HTTP servers.

#### Scenario: Invoke a bound server tool

- **GIVEN** the host approves an MCP tool and the factory binds it
- **WHEN** a worker calls that tool with valid input
- **THEN** the control plane invokes the approved tool and returns its result through the worker tool loop

#### Scenario: Refuse a tool outside the allowlist

- **WHEN** a worker requests an MCP tool the host or factory has not approved
- **THEN** the runtime refuses the call without invoking that remote tool

#### Scenario: Keep service credentials on the control plane

- **GIVEN** a configured MCP server requires authentication
- **WHEN** the workspace shows its tool binding or the worker requests a tool
- **THEN** the workspace and worker receive the public tool metadata while the control plane applies the configured credential
