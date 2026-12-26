## Context

Open Factory Spec defines the workers, stage transitions and human gates. OpenSpec describes the requested change through its proposal, design, task list and requirement deltas. These files serve different purposes in the same workflow.

## Goals / Non-Goals

**Goals:** Run the factory on a single host, preserve the approved request and worker handoffs, expose activity and review artifacts, and make the destination repository and worker apparent before submitting a request.

**Non-Goals:** Distributed scheduling, hosted identity, automatic remote merges and full execution support for every Open Factory Spec component.

## Decisions

1. **Reuse the durable runtime.** Keep SQLite as the source of truth for threads and transitions. Use server-sent events to refresh the operator's current view when state changes.
2. **Use the factory definition for orchestration.** Plumb prepares the change artifacts, the operator approves or rejects them, Rivet implements the approved work, and Folio records the handoff. Standalone worker conversations support direct follow-up.
3. **Keep review inside the workspace.** Use custom React surfaces for the conversation, stage activity, specification and Git patch. This directly uses the factory's persisted thread and gate state. CopilotKit is an integration option for an AG-UI client when interoperability becomes a requirement.
4. **Keep source changes reviewable.** Execute edits in a per-thread clone and use Git's patch format to transfer the result. Where configured, run verification in a Docker container with network access disabled and expose execution evidence in the activity view.

## Risks / Trade-offs

- **Single-node capacity** limits scale. Bound worker concurrency and persist the queue so a restart can resume pending work.
- **Model compatibility** depends on the provider's tool-call API. Keep an explicit demo mode and surface provider failures in thread activity.
- **Verification environment** depends on the selected image. Keep its dependencies under operator control and report results separately from the worker's summary.
