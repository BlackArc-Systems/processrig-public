## Why

BlackArc can execute versioned factories, but authors still need to assemble many definitions by hand. Operators need to bring existing worker and skill files into a factory, edit its workflow, connect approved tools and event sources, and run independent stages concurrently.

## What Changes

- Import Markdown workers and skills, and edit the same versioned blueprint through YAML and a visual graph.
- Support time-zone-aware calendar schedules and scheduled intake from approved HTTP event feeds and read-only Jira searches.
- Connect factory workers to host-approved tools over MCP Streamable HTTP.
- Add, replace, and remove managed model credentials against host-configured endpoints.
- Accept a host-provisioned Sign in with ChatGPT access token for eligible inference.
- Add an Open Factory Spec extension for parallel nested scopes with isolated branch workspaces and conflict detection.
- Surface provider and tool usage alongside stage evidence.

## Capabilities

### New Capabilities

- `factory-authoring`: Import reusable source and author a versioned blueprint visually or in YAML.
- `scheduled-event-intake`: Dispatch time-zone-aware scheduled work and deduplicated events from configured sources.
- `mcp-tools`: Bind approved remote MCP tools to a factory.
- `provider-credential-management`: Manage provider API keys against host-configured endpoint templates.
- `parallel-blueprints`: Run and join independent branches without sharing their working directories.
- `run-evidence`: Show stage, provider, and tool attribution for execution evidence.

## Impact

This change extends Factory Studio, the blueprint loader and engine, operation scheduling, and the tool adapter registry. The control plane stores factory revisions and event keys, and obtains integration credentials from the operator's server configuration.
