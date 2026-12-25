## Why

The factory can review and execute a linear coding workflow on one host. Operators need to run different kinds of work with separate definitions and permissions, represent routes and nested review cycles in those definitions, place verification capacity on a separate host, and deliver completed changes directly to registered GitHub repositories.

## What Changes

- Execute locally defined Open Factory Spec branches, nested stages, and conditional human gates.
- Provide an authenticated verification runner service that receives an isolated workspace snapshot for each check.
- Add operator-initiated GitHub pull requests for eligible completed threads on opted-in projects and an explicit factory setting for automatic delivery.
- Manage multiple factory definitions, prompts, and local skills from the workspace with durable revisions.
- Attach text and tabular evidence to work requests and retrieve individual deliverable files.
- Configure factory-scoped tools, registered HTTP endpoints, and Composio connections.
- Start factory work through schedules and authenticated triggers.

## Capabilities

### New Capabilities

- `blueprint-orchestration`: Evaluate semantic routes and gate conditions and execute scoped local workflow graphs.
- `remote-verification`: Verify a per-request workspace snapshot on a separate self-hosted Docker runner.
- `github-delivery`: Publish an eligible completed change to a registered GitHub destination on operator request.
- `factory-management`: Manage independent factories and pin their source revisions to threads.
- `factory-tool-access`: Limit built-in and connected tools to the permissions of each factory.
- `factory-automation`: Create durable factory threads from schedules and authenticated external triggers.
- `factory-deliverables`: Attach source material to requests and retrieve finished work products individually.

## Impact

This change extends factory validation and blueprint execution, adds a separate optional verification service, and gives the workspace factory management and delivery controls. The runtime stores factory revisions and automation state on the control plane. Deployment administrators configure service credentials on the server.
