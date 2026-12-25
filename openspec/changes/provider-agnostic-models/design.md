## Context

Workers and workflow judges share a model harness that currently assumes OpenAI-compatible chat completion responses. The factory needs the same execution protocol across providers with different message, tool-call, and usage formats.

## Goals / Non-Goals

**Goals:** Allow local and hosted endpoints in one installation, route a role to its configured provider and model, retain tool-call behavior, and expose model discovery through the authenticated workspace.

**Non-Goals:** Model hosting, automatic provider failover, or identical feature support across all models.

## Decisions

1. **Register providers by name in server configuration.** A profile declares its adapter type, endpoint, optional credential environment variable, and optional curated model IDs. Credentials are resolved only on the control plane.
2. **Route workers independently.** A worker or role override can select a provider/model pair. Otherwise the default profile handles the model ID. Keep existing single-endpoint deployments usable as a legacy profile. Pin the resolved model, provider and endpoint identity for new threads.
3. **Keep one internal execution protocol.** Provider adapters translate messages and tools to their native formats, then normalize output text, tool calls and provider-reported usage before returning to the worker loop. Workflow routing uses the same adapter as its assigned worker.
4. **Discover on the server.** Obtain model IDs from the selected profile's provider or curated list. Send model IDs and public provider labels to Studio without sending credentials.

## Risks / Trade-offs

- Some models support only text. Configured workers that need repository tools or structured routing require a compatible model and endpoint.
- Providers differ in the model IDs they expose. Preserve IDs so the runtime can send the provider's identifier as configured.
- Provider availability can change over a thread's lifetime. Report an unavailable pin so operators can restore the configured provider or start new work.
