## Context

The OFS schemas validate individual resources. ProcessRig must also resolve paths and references, compile effective execution settings, and enforce declared capabilities before dispatch.

## Decisions

- Include authored resources in the revision digest. Retain independent worker and scorer defaults. Resolve worker-local skills before shared skills, and restrict worker tool descriptors to established tool IDs.
- Keep webhook secret values in a host-managed registry. Verify credentials on the raw bounded request, match scalar predicates, and deduplicate deliveries before enqueueing. Send only the selected evidence field to the worker.
- Keep named verification images on an operator allowlist. Use offline, non-root Docker sessions with disposable snapshots. Enforce factory and worker constraints on integrations independently of platform model traffic.
- Store evaluation results and variant provenance on the control plane. Run benchmark trials in ordinary isolated workspaces with outbound tools and delivery disabled. Preserve human gates.
- Group operational screens by task. Edit resources using the same revision-checked source API as the blueprint.

## Limitations

This design covers local resources, named Linux Docker verification, and supported webhook schemes. Unavailable external harnesses, hook formats, and shared-component resolvers are reported explicitly. It does not provision cloud runners or grant new repository credentials.
