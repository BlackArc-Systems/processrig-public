## Context

Factory files are already validated and saved as durable revisions, and threads retain their intake revision. The same revision system can support authoring in Studio, additional intake mechanisms, parallel execution, and clearer trace attribution.

## Goals / Non-Goals

**Goals:** Make it possible to assemble a factory in Studio, route scheduled events through the existing durable intake, restrict remote integrations to operator-configured actions, and join independent branch work safely.

**Non-Goals:** Full upstream Open Factory Spec conformance, automatic resolution of conflicting branch edits, or exposing arbitrary MCP endpoints directly to workers.

## Decisions

1. **Keep Open Factory Spec source authoritative.** Import Markdown into the supported worker or skill paths. Apply visual graph changes to the same YAML working copy that Studio presents. Validate the whole definition before activating a new revision.
2. **Keep scheduled work in the thread system.** Interpret calendar expressions in their configured time zone. Normalize a remote feed to stable event IDs and bounded context, then use factory and automation identities to deduplicate intake. Jira polling runs a configured read-only query.
3. **Make MCP permissions explicit.** The host configures a Streamable HTTP endpoint, credentials, and approved tool names. A factory binds selected tools and sends calls through the existing worker tool loop.
4. **Keep parallel workspaces separate.** A parallel nested scope runs ready siblings in independent copies of a common input snapshot. Dependencies wait until the earlier siblings have joined. Inspect branch changes before combining them. If branch changes conflict, surface the conflict so the operator can revise the workflow or request. Human gates belong to the surrounding scope and run after the join.
5. **Attach execution evidence to the operation that produced it.** Identify stage, worker, provider, and tool in persisted activity wherever available. Aggregate comparable measurements from actual trace data.
6. **Keep managed provider keys bound to server-configured endpoints.** A browser operator selects an existing endpoint template, creates a named connection, and updates its API key through a write-only interface. The control plane stores the keys in an owner-only encrypted vault and returns only public connection metadata.
7. **Consume externally authorized plan tokens on the host.** Use a separate provider adapter for a host-provisioned Sign in with ChatGPT access token. Bind inference to the public OpenAI Responses API. The authorizing client owns the registration and token renewal.

## Risks / Trade-offs

- **Calendar schedules can cross daylight-saving changes.** Treat time zones explicitly and use a persisted run key to prevent repeats of the same dispatch slot.
- **Remote feeds can return previous events.** Require stable source identifiers and preserve deduplication records across restarts.
- **Parallel branches can change the same paths.** Detect collisions before applying branch output to the shared workspace.
