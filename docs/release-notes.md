# ProcessRig release notes

## 0.3.0

- **Ticket and email intake.** Set up a Jira Cloud connection in Settings, or bind Composio Gmail reads for email-based workflows. Create and edit schedules with time zones, frequencies, and day checkboxes.
- **Factory Studio.** Browse worker folders with nested skills and tool notes, configure a later OpenSpec gate, select the stage for rejected work, and bind scripts to approved local Linux runners.
- **Business workflow templates.** Run quote and service requests through multiple workers, human review, and downloadable handoffs.
- **Shared components.** Use registered Git sources for reusable skills and other factory resources. [OFS compatibility boundaries](ofs-compatibility-ledger.md)

## 0.2.0 preview

- **Needs input.** Model-backed workers can pause a thread for an operator answer or text attachment. Pending requests survive a restart and free the worker slot while waiting.
- **Stage recovery.** An operator can retry a failed stage from its workspace checkpoint in the same thread, with earlier approvals intact. The failed attempt’s trace and patch remain available for inspection.
- **Review and handoffs.** Draft revisions can be edited or returned for changes at approval gates. Required lifecycle hooks can pause a parent run until a linked child completes.
- **Starter workers.** The bundled workflow uses Plumb for design, Rivet for implementation, and Folio for handoff.

[Worker input and stage recovery](operations.md#respond-to-a-worker-or-retry-a-stage) · [Upgrade an existing checkout](#upgrade-an-existing-checkout)

## 0.1.0 preview

ProcessRig by BlackArc combines a self-hosted factory runtime, a versioned operator workspace, and optional integrations. The application ships as source in this repository.

### Highlights

- **Spec-driven work.** Plumb produces OpenSpec artifacts, an operator reviews the plan, Rivet implements and verifies approved work, and Folio prepares the handoff. Standalone worker conversations support follow-up.
- **Factory Studio.** Create independent factories, import OFS trees and worker folders, edit blueprints visually or in YAML, and validate before activating a revision. Threads keep their intake revision. Starter workflows include V-model and agentic development lifecycle templates.
- **Workflow controls.** Run semantic routes and gates, nested scopes, and dependency-aware parallel branches. The runtime reports conflicts before joining overlapping edits.
- **Model profiles.** Route workers to OpenAI-compatible Chat Completions, OpenAI Responses, Anthropic, or Gemini. Discover model IDs, assign models in editable factories, and manage API keys for approved endpoint templates.
- **ChatGPT plan inference.** Provision an externally authorized access token on the host for eligible use of the public OpenAI Responses API. [Setup](operations.md#use-an-authorized-chatgpt-plan-token)
- **Automation and integrations.** Use calendar schedules, event feeds, read-only Jira search, authenticated intake, direct MCP, Composio, and registered HTTP endpoints.
- **Governance and evaluation.** Apply approval and tool policies, inspect audit events, score completed work, and benchmark configurations against pinned Git checkouts. [OFS compatibility](ofs-compatibility-ledger.md)
- **Delivery.** Record verification with a local or remote Docker runner. Download text deliverables and Git patches, or publish a draft pull request for an opted-in GitHub project.

### Upgrade an existing checkout

1. Back up the configured data directory.
2. Run `npm ci`, `npm run validate`, `npm test`, and `npm run build`.
3. Restart the control plane with its existing data directory and settings. Existing single-endpoint model configuration remains supported. Add optional provider, integration, or runner settings independently.
4. Update any schedules, lifecycle hooks, or API calls that target standalone workers in the bundled factory. Use `plumb`, `rivet`, and `folio` in place of `astra`, `sol`, and `luna`, respectively. Existing model and provider environment overrides still apply. [Worker model settings](operations.md#assign-models-to-workers)
5. Recheck a waiting gate, a model-backed thread, and each enabled integration before opening the instance to operators.

The current deployment model is one control plane and one write-owning process per data directory. Verification can use a separate runner. Release verification uses scripted demo runs, local model or provider fixtures, and isolated connector tests. Test your own credentials, provider account, network, and repositories before enabling external delivery. [Operations](operations.md) · [Enterprise evaluation](enterprise.md) · [OpenSpec change records](../openspec/changes/)
