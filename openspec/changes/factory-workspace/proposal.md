## Why

The repository has a factory definition, an execution engine and an interface prototype. Operators need a working application that takes a request through planning, review, implementation and handoff on infrastructure they control.

## What Changes

- Restore the local application and factory validation command.
- Give operators a workspace for conversations, approval decisions, run activity and patch review.
- Give Plumb, Rivet and Folio dedicated roles and preserve their handoffs in the full workflow.
- Surface OpenSpec change artifacts for review before implementation.
- Support an optional isolated verification tool on a self-hosted runner.

## Capabilities

### New Capabilities

- `factory-workspace`: Launch, observe and review spec-driven work from a self-hosted operator workspace.

### Modified Capabilities

## Impact

The HTTP service and React client share the durable thread runtime. Factory configuration remains in Open Factory Spec files. Operators need Node.js and Git. Model-backed execution requires a compatible endpoint with tool calling. Container-based verification requires an operator-supplied image and Docker.
