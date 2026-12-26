<div align="center">

![ProcessRig by BlackArc](docs/assets/processrig-banner.webp)

# ProcessRig

**A self-hosted workspace that turns a request into a reviewed spec, a verified change, and a draft pull request, with a human approval at every point that matters.**

[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-c9f76b?style=flat-square&labelColor=171b16)](LICENSE)
[![Node.js 22.13+](https://img.shields.io/badge/node-%E2%89%A522.13-c9f76b?style=flat-square&labelColor=171b16)](https://nodejs.org)
[![Open Factory Spec 0.2](https://img.shields.io/badge/Open%20Factory%20Spec-0.2.0-c9f76b?style=flat-square&labelColor=171b16)](docs/open-factory-spec.md)
[![Self-hosted](https://img.shields.io/badge/deploy-self--hosted-c9f76b?style=flat-square&labelColor=171b16)](docs/systemd.md)
[![Status: public preview](https://img.shields.io/badge/status-public%20preview-f5c27e?style=flat-square&labelColor=171b16)](docs/release-notes.md)

[Quick start](#quick-start) · [How it works](#how-it-works) · [Tour](#a-quick-tour) · [Architecture](#architecture) · [Factories as code](#factories-as-code) · [Security](#security-model) · [Docs](#documentation)

</div>

![ProcessRig workspace in dark mode, with the composer ready to start a coding workflow](docs/assets/overview-dark.webp)

## Why ProcessRig

AI agents can write code fast. The hard part is trusting what they write. ProcessRig puts the work on rails:

- **Spec before code.** A planning worker drafts an [OpenSpec](https://github.com/Fission-AI/OpenSpec) proposal, design, tasks, and requirements. Nothing gets built until you approve it.
- **You hold the gate.** Edit the draft, request changes, or approve. Every revision is versioned and every decision is recorded.
- **Verified, not vibed.** Changes happen in an isolated Git workspace. Checks run in a Docker container with no network access.
- **Your models, your box.** Use OpenAI, Anthropic, Gemini, an eligible ChatGPT plan, or any OpenAI-compatible endpoint, including local models. Mix them per worker.
- **Workflows are files.** A factory is a folder of YAML and Markdown that follows the open [Open Factory Spec](https://github.com/warpdotdev/open-factory-spec). Review it, version it, and share it like code.
- **One process, one folder.** A single Node.js control plane and one local SQLite data directory. No cluster, no vendor cloud.

## How it works

![A work order moves from intake, to a drafted spec, to a human approval gate, to implementation and verification, to a handoff with a Git patch or draft pull request](docs/assets/how-it-works.svg)

A **worker** is a named AI role on your team. Its model generates the work, its instructions define the job, and its allowed tools determine what it can do. The bundled coding factory ships three starter workers:

| Worker | Role | In the default workflow |
| --- | --- | --- |
| **Plumb** | Designs interfaces, investigates the request, drafts the plan | Writes the OpenSpec change, then pauses for your approval |
| **Rivet** | Researches the codebase, implements approved changes, runs checks | Edits the workspace and records verification evidence |
| **Folio** | Writes the handoff, documentation, or release notes | Summarizes behavior, verification, and open items |

You can use one worker for every stage, or add specialists of your own. A blueprint needs one foreman to coordinate routing.

## Quick start

Install Node.js 22.13 or later, npm, and Git. Then run:

```sh
git clone https://github.com/BlackArc-Systems/process-rig.git
cd process-rig
npm ci
npm run build
npm start
```

[Open ProcessRig locally](http://127.0.0.1:7310) at `http://127.0.0.1:7310`. No provider account is needed: with no models configured, ProcessRig runs in **demo mode** with canned worker output so you can walk the whole flow.

1. Select **Try a sample** to fill the composer, then select **Start run**.
2. When the thread reaches the approval gate, open **Review draft**. Edit a file and save a revision, or leave feedback and select **Request changes**. Approve the latest draft to start implementation.
3. Follow each stage in the thread. For model-backed work, inspect the verification results and download any generated files or Git patch.

Copy `.env.example` to `.env` to change the defaults, or open **Settings** to add provider keys. [Configure worker models](docs/operations.md#assign-models-to-workers)

## A quick tour

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/thread-approval-gate.webp" alt="A thread paused at the approval gate, asking the operator to approve the OpenSpec change"/>
      <p><b>Approval gates.</b> The run pauses until you decide. Add a note, request changes, reject, or approve.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/draft-review.webp" alt="Draft review panel showing the OpenSpec proposal with revision history and an Edit file button"/>
      <p><b>Versioned draft review.</b> Read the generated spec file by file. Edit in place and save a new revision.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/thread-trace.webp" alt="Thread trace listing every event, filterable by tools, verification, routing, review, and hooks"/>
      <p><b>Full trace.</b> Every stage, tool call, routing decision, gate, and hook, filterable and timestamped.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/blueprint-view.webp" alt="Blueprint canvas showing Start, Design, Approval, Implement, Document, and End nodes"/>
      <p><b>Live blueprint.</b> See the workflow as a graph and where each thread is right now.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/factory-studio.png" alt="Factory Studio with the visual blueprint editor and source file tools"/>
      <p><b>Factory Studio.</b> Edit stages visually or as source, import worker folders, and save validated revisions.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/governance.webp" alt="Governance page showing factory policy and per-worker runner, network, secrets, and tools"/>
      <p><b>Governance.</b> One page for factory policy, per-worker tools and network rules, and the audit trail.</p>
    </td>
  </tr>
</table>

## Think in work orders

A **factory** is the setup for a team. A **thread** is one work order that moves through it.

```mermaid
flowchart LR
    F["🏭 Factory<br/>team setup, versioned"] --> B["🧭 Blueprint<br/>the workflow"]
    B --> S1["Stage"] & S2["Stage"] & G{{"Gate<br/>human review"}}
    S1 --> W["👷 Worker<br/>role + instructions"]
    W --> SK["📘 Skills"] & M["🧠 Model"] & T["🔧 Tools"]
    T --> C["🔌 Connections"]
    TH["🧾 Thread<br/>one work order"] -.runs.-> B
    TH --> WS["📁 Workspace<br/>isolated Git copy"]
    TH --> A["📦 Artifacts<br/>spec, patch, PR"]
    AU["⏰ Automation<br/>cron · trigger · hook"] -.starts.-> TH
```

| Concept | In a work order |
| --- | --- |
| **Factory** | The team setup. It defines the roles, instructions, workflow, and tools available for a kind of work. Saving edits creates a revision for new threads. |
| **Blueprint** and **stage** | The workflow and its steps. A stage assigns a worker, describes a task, and tells ProcessRig where to go next. |
| **Worker** and **skill** | The role and the reusable playbook. A Release reviewer is a worker. A checklist for reviewing a release is a skill that several workers can use. |
| **Model** and **provider** | The AI that does the work and the service that runs it. Plumb and Rivet can use the same model or different models, including local and hosted ones. |
| **Tool** and **connection** | A tool is an action the worker can take, such as reading a file or looking up a ticket. A connection gives an approved tool access to a particular service or account. |
| **Gate** | A review step. The thread pauses while an operator decides whether to proceed. |
| **Thread**, **run**, and **workspace** | The work order, its execution, and the isolated Git working copy used for changes. A standalone worker conversation can continue in the same thread. |
| **Artifact** | Something you can review or take away, such as an OpenSpec proposal, generated report, Git patch, or draft pull request. |
| **Automation**, **cron**, and **trigger** | An intake rule, a calendar schedule, and the event that starts work. For example, start a release review every Monday or start a workflow when an approved event feed returns a new item. |
| **Lifecycle hook** | A handoff from one run to another. When a selected stage finishes, start a review in this factory or another one. The original run can continue immediately or wait for a required review. [Configure lifecycle hooks](docs/operations.md#start-a-run-from-a-lifecycle-event) |

**Open Factory Spec** describes the factory and how it works. **OpenSpec** describes one software change through its proposal, design, requirements, and tasks. [ProcessRig’s OFS guide](docs/open-factory-spec.md) · [Open Factory Spec](https://github.com/warpdotdev/open-factory-spec) · [OpenSpec](https://github.com/Fission-AI/OpenSpec)

## Architecture

![ProcessRig architecture: operators and intake, the Node.js control plane, outbound models, tools, verification and GitHub, and one local data directory](docs/assets/architecture.svg)

### The life of a run

```mermaid
sequenceDiagram
    autonumber
    actor Op as Operator
    participant API as Control plane
    participant Eng as Blueprint engine
    participant W as Worker harness
    participant LLM as Model provider
    participant SB as Docker sandbox
    participant GH as GitHub

    Op->>API: Start run (request + attachments)
    API->>API: Pin models, snapshot factory revision, queue thread
    API->>Eng: Next stage: Design
    Eng->>W: Run Plumb
    W->>LLM: Prompt + allowed tools
    LLM-->>W: OpenSpec proposal, design, tasks
    W-->>Eng: Stage result
    Eng-->>Op: Gate opens, thread waits
    Op->>API: Edit draft / request changes / approve
    Eng->>W: Run Rivet in isolated Git workspace
    loop Up to 25 model rounds
        W->>LLM: Next step
        LLM-->>W: Tool calls (read, write, verify)
        W->>SB: verify: no network, read-only, caps dropped
        SB-->>W: Exit code + output
    end
    Eng->>W: Run Folio
    W-->>API: Handoff, Git patch, full trace
    API->>GH: Push blackarc/thread-id branch, open draft PR (opted-in projects)
```

### Thread states

```mermaid
stateDiagram-v2
    direction LR
    [*] --> queued
    queued --> running
    running --> waiting: gate opens
    waiting --> running: approved
    waiting --> rejected
    running --> hook_wait: required review
    hook_wait --> running: review done
    running --> completed
    running --> failed
    completed --> [*]
```

Stages run one after another or in parallel branches, each in its own copy of the workspace. A thread can be canceled while it is queued, running, or waiting.

### Repository layout

```text
processrig/
├── apps/
│   ├── server/          HTTP API, SSE events, thread pump, automations, static web
│   ├── web/             React + Vite workspace and Factory Studio
│   └── cli/             `validate` for factories in CI
├── packages/
│   ├── engine/          Blueprint state machine, routing, OpenSpec stages
│   ├── harness-api/     Worker loop: model rounds, file tools, verify, delegation
│   ├── ofs-loader/      Open Factory Spec loading, validation, shared components
│   ├── factory-policy/  Tool allowlists, protected paths, network hosts, hooks
│   ├── model-providers/ OpenAI, Anthropic, Gemini, ChatGPT plan, compatible endpoints
│   ├── mcp-tools/       MCP over Streamable HTTP, writes only when allowed
│   ├── http-tools/      Approved HTTP tool definitions
│   ├── composio/        Read-only GitHub, Jira, Linear, Slack lookups
│   ├── sandbox/         Docker verification, local or remote runner
│   ├── github-delivery/ Branch push and draft pull requests
│   ├── automation/      Schedules and lifecycle hooks
│   ├── event-sources/   JSON feed and Jira JQL intake
│   ├── evaluation/      Scorers, model judges, benchmarks
│   └── run-store/       SQLite persistence for threads and events
├── factories/minimal/   The bundled coding factory (Plumb, Rivet, Folio)
└── docs/                Operations, deployment, enterprise, OFS guides
```

## Factories as code

A factory is a plain folder. This is the bundled one:

```text
factories/minimal/
├── factory.yaml            Blueprint, stages, gates, standalone workers
├── stages/                 research.md · implement.md · document.md
├── workers/
│   ├── plumb/worker.md
│   ├── rivet/worker.md
│   └── folio/worker.md + skills/
├── runners/node-linux.yaml Approved verification image
├── scorers/                Evaluation rubrics
├── benchmarks/             Repeatable task suites
└── webhooks/               Intake definitions
```

And the blueprint at its heart:

```yaml
blueprint:
  worker: plumb
  start:
    to: research
  stages:
    research:
      displayName: Design the change
      worker: plumb
      prompt: { file: stages/research.md }
      gates:
        implementation-approval:
          prompt: Approve the OpenSpec change for implementation?
      to: implement
    implement:
      displayName: Implement the change
      worker: rivet
      prompt: { file: stages/implement.md }
      to: document
    document:
      displayName: Document the change
      worker: folio
      prompt: { file: stages/document.md }
      to: end
```

Validate any factory from the command line or in CI with `npm run validate`.

### Bring a spec or add a worker

Use the composer's **Attach input files** paperclip to supply a spec, brief, or other evidence for one thread. You can also give the worker the path to a spec in a registered repository. In the bundled coding workflow, Plumb uses that context to draft the OpenSpec package and the workflow still opens its approval gate.

Open **Factory → Blueprint & files**. Use **New factory** to start from a template, or **Import factory** to upload an existing Open Factory Spec folder or select its YAML and Markdown files individually. Include `factory.yaml` and the worker files it references. Review the destinations and select **Import and validate**, then **Open factory**.

The bundled default factory is read-only in Studio. Upload actions there open a dialog that guides you through creating an editable factory.

- To write a worker from scratch, select **New source file**, enter `workers/<id>/worker.md`, and choose **Add file**. Edit the generated instructions.
- To reuse a worker, select **Upload worker folder** and choose the folder with `worker.md` at its root. Review the worker ID and the Markdown files under `skills/` and `tools/`. Optionally select **Show in Worker Chat**, then select **Add worker folder to draft**.
- To upload an individual Markdown or YAML file, select **Upload source file** and review its destination. For a shared skill, choose **Factory skill**.

Choose **Save changes** to validate and activate the draft. Keep reusable instructions in the factory and task-specific material in the thread. [Worker and spec setup](docs/operations.md#create-a-worker-or-attach-a-specification)

<details>
<summary><b>Example: add a release reviewer that runs every Monday</b></summary>

1. Create an editable **Software** factory and open it. Import a Markdown skill to `skills/release-review/SKILL.md` with **Register with this factory** selected. A small playbook is enough to begin.

   ```markdown
   ---
   name: release-review
   description: Review a change against its approved acceptance criteria.
   ---

   Compare the change with each approved acceptance criterion.
   Record the evidence, any gaps, and the next action.
   ```

2. Add `workers/release-reviewer/worker.md` in **Source files** and use these instructions.

   ```markdown
   ---
   workerRole: custom
   description: Reviews completed changes for release readiness.
   x-blackarc:
     displayName: Release reviewer
     skills: [skills/release-review/SKILL.md]
     tools: [list_files, read_file]
   ---

   Apply the release-review skill to the completed change.
   Report blockers and cite the evidence for each conclusion.
   ```

3. In **Blueprint editor**, select **Implement the change** and choose **Add after selected** with **Worker stage** selected. Name the stage **Review release**, select `release-reviewer` as its **Worker**, and set its prompt to review the implementation against the approved criteria. Use **Add gate** on the new stage if you want a human to accept that review before handoff. Save the draft.
4. To make the worker available in **Worker Chat**, append `release-reviewer` to `x-blackarc.standaloneWorkers` in `factory.yaml` and save. In **Factory → Worker models**, assign a model if the worker needs one explicitly.
5. Under **Automations → New schedule**, choose **Start workflow** and **Coding workflow**. Enter `0 9 * * 1` with time zone `America/Chicago` for Mondays at 9 a.m. Select your release repository, write the instructions, check **Enable when saved**, and select **Save schedule**. The schedule starts the whole workflow, including its approval gate. Try the sequence in demo mode or connect a model for a working release review. [Schedule or trigger work](docs/operations.md#schedule-or-trigger-work)

</details>

## Security model

ProcessRig is built for one trusted operator group per instance. [Enterprise evaluation](docs/enterprise.md) covers the full data flow.

| Layer | Control |
| --- | --- |
| **Access** | Loopback only by default. A shared operator token (24+ characters) is required before you expose it. HttpOnly, SameSite=Strict, 12-hour sessions, or a bearer token for the API. CSP and cross-origin blocking. |
| **Credentials** | Provider and integration keys stay on the server, encrypted with AES-256-GCM in owner-only files. They never enter worker prompts. |
| **Worker tools** | Factory and worker allowlists, protected paths, approved network hosts, and `preToolUse` hooks. MCP write tools need explicit `allowWrites`. Composio lookups are read-only. |
| **Verification** | Docker with `--network none`, a read-only root, dropped capabilities, and discarded writes. Run it locally or on a separate host. |
| **Delivery** | A draft pull request only, only for opted-in projects, and only after at least one approved gate. |
| **Audit** | Every thread event, gate decision, draft revision, and factory change is recorded. |

Per-user identity and SSO are not part of this release. Report vulnerabilities through the [security policy](SECURITY.md).

## Run and deploy

Use hosted or local models, scheduled event intake, approved tools, and optional Docker verification. A completed approved change can be delivered as a draft pull request for an opted-in GitHub project. Eligible ChatGPT plan inference uses an externally authorized access token provisioned on the host. [ChatGPT plan setup](docs/operations.md#use-an-authorized-chatgpt-plan-token)

In **Factory**, open **Automations** to schedule work, **Tools & skills** to see its capabilities, and **Runtime** to check configuration. **Settings** holds shared provider credentials, the Composio project key, and the GitHub access token and project destinations. [Operations](docs/operations.md#navigate-the-workspace)

| Variable | Default | Purpose |
| --- | --- | --- |
| `BSF_HOST` / `BSF_PORT` | `127.0.0.1` / `7310` | Listen address |
| `BSF_DATA_DIR` | `.blackarc` | The one data directory to back up |
| `BSF_TOKEN` | unset | Operator token, required off loopback |
| `BSF_SECURE_COOKIE` | unset | Set `true` behind a TLS proxy |
| `BSF_PROJECTS` | unset | Register local Git checkouts, for example `{"sample":"/srv/git/sample"}` |
| `BSF_PROVIDERS` | unset | Server-managed model profiles |
| `BSF_MODEL_PLUMB` (and others) | unset | Pin a `profile-id:model-id` per starter worker |
| `BSF_CONCURRENCY` | `2` | Threads that run at once |

See [`.env.example`](.env.example) and [Operations](docs/operations.md) for the full list.

Validate the checkout in CI with `npm ci`, `npm run validate`, `npm test`, and `npm run build`. Run ProcessRig under systemd to start at boot and recover automatically after a crash. [systemd deployment](docs/systemd.md)

## Documentation

| Guide | What it covers |
| --- | --- |
| [Operations](docs/operations.md) | Workspace tour, models, workers, automations, hooks, runners, delivery |
| [systemd deployment](docs/systemd.md) | Service accounts, private access, recovery |
| [Enterprise evaluation](docs/enterprise.md) | Access, data flow, permissions, backups |
| [Open Factory Spec guide](docs/open-factory-spec.md) | How ProcessRig reads and extends OFS |
| [OFS compatibility ledger](docs/ofs-compatibility-ledger.md) | Supported and extended spec features |
| [Release notes](docs/release-notes.md) | What changed in each release |

## License

[Apache License 2.0](LICENSE) · [Security policy](SECURITY.md). Vendored references retain their own licenses.

<div align="center"><sub>Built by <b>BlackArc</b>.</sub></div>
