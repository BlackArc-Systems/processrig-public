## Why

ProcessRig imports factory blueprints and workers. Operators also need to author and exercise the execution, intake, governance, and evaluation resources defined by Open Factory Spec 0.2.0.

## What Changes

- Load runner and webhook YAML, shared and worker-local skills, scoped tool descriptions, stage prompt files, scorers, and benchmark suites from a factory revision.
- Run local offline verification with approved named Docker profiles and authenticate webhook intake using per-source credentials.
- Apply approval, protected path, outbound integration, and delivery policies. Record activation and webhook activity in the instance audit.
- Score run evidence and execute benchmark tasks and configurations in isolated workspaces, with persistent results.
- Provide focused Studio views for stages and operational resources, plus dedicated Governance and Evaluation pages.

## Capabilities

### New Capabilities

- `ofs-operations` covers resource authoring, runtime admission, secure intake, and reproducible evaluation.

## Impact

Factory source validation, workflow admission, the verification runner, integration dispatch, the HTTP API, SQLite persistence, and Studio navigation change. Existing factories can continue using instance defaults. Runtime capabilities that cannot enforce a declaration report an error.
