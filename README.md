# ProcessRig

A **worker** is a named AI role on your team. Its model generates the work, its instructions define the job, and its allowed tools determine what it can do. Astra, Sol, and Luna are starter workers. You can use one worker for several stages or add roles of your own.

ProcessRig is a self-hosted, open-source workspace by BlackArc for running work from a specification through review and delivery.

![ProcessRig by BlackArc](docs/assets/processrig-banner.webp)

## Quick start

Install Node.js 22.13 or later, npm, and Git. From this checkout, run the following.

```sh
npm ci
npm run build
npm start
```

Open the workspace, select **Try a sample** to fill the composer, then select **Start run**. The demo uses scripted workers and runs without provider credentials. Copy `.env.example` to `.env` if you need to change the defaults. [Open ProcessRig locally](http://127.0.0.1:7310)

1. Select **Coding workflow**, describe a change, and choose a registered repository or a new workspace.
2. Review the proposed OpenSpec change and approve it to start implementation.
3. Follow each stage in the thread. For model-backed work, inspect the verification results and download any generated files or Git patch.

![ProcessRig overview with the workflow composer and recent activity](docs/assets/factory-overview.png)

## Think in work orders

Think of a factory as the setup for a team and a thread as one work order that moves through it.

| Concept | In a work order |
| --- | --- |
| **Factory** | The team setup. It defines the roles, instructions, workflow, and tools available for a kind of work. Saving edits creates a revision for new threads. |
| **Blueprint** and **stage** | The workflow and its steps. A stage assigns a worker, describes a task, and tells ProcessRig where to go next. |
| **Worker** and **skill** | The role and the reusable playbook. A Release reviewer is a worker. A checklist for reviewing a release is a skill that several workers can use. |
| **Model** and **provider** | The AI that does the work and the service that runs it. Astra and Sol can use the same model or different models, including local and hosted ones. |
| **Tool** and **connection** | A tool is an action the worker can take, such as reading a file or looking up a ticket. A connection gives an approved tool access to a particular service or account. |
| **Gate** | A review step. The thread pauses while an operator decides whether to proceed. |
| **Thread**, **run**, and **workspace** | The work order, its execution, and the isolated Git working copy used for changes. A standalone worker conversation can continue in the same thread. |
| **Artifact** | Something you can review or take away, such as an OpenSpec proposal, generated report, Git patch, or draft pull request. |
| **Automation**, **cron**, and **trigger** | An intake rule, a calendar schedule, and the event that starts work. For example, start a release review every Monday or start a workflow when an approved event feed returns a new item. |

**Open Factory Spec** describes the factory and how it works. **OpenSpec** describes a particular software change through its proposal, design, requirements, and tasks. [ProcessRig’s OFS guide](docs/open-factory-spec.md) · [Open Factory Spec](https://github.com/warpdotdev/open-factory-spec) · [OpenSpec](https://github.com/Fission-AI/OpenSpec)

## Why the starter has three workers

The coding starter separates planning, implementation, and handoff so you can review a change before work begins and trace the handoffs afterward.

- **Astra** designs interfaces, investigates the request, and drafts the plan.
- **Sol** researches the codebase, implements approved changes, and runs configured checks.
- **Luna** writes the handoff, documentation, or release notes.

A blueprint needs one foreman to coordinate routing. That same worker can handle every stage, or you can assign stages to specialists. For a focused conversation, open **Worker Chat**, choose Astra, Sol, or Luna, and select **Send**. Use **Past conversations** to continue an earlier chat. [Configure worker models](docs/operations.md#assign-models-to-workers)

## Bring a spec or add a worker

Use the composer's **Attach input files** paperclip to supply a spec, brief, or other evidence for one thread. You can also give the worker the path to a spec in a registered repository. In the bundled coding workflow, Astra uses that context to draft the OpenSpec package and the workflow still opens its approval gate.

Open **Factory → Blueprint & files**. Use **New factory** to start from a template, or **Import factory** to upload an existing Open Factory Spec folder or select its YAML and Markdown files individually. Include `factory.yaml` and the worker files it references. Review the destinations and select **Import and validate**, then **Open factory**.

The bundled default factory is read-only in Studio. Upload actions there open a dialog that guides you through creating an editable factory.

- To write a worker from scratch, select **New source file**, enter `workers/<id>/worker.md`, and choose **Add file**. Edit the generated instructions.
- To reuse a worker, select **Upload worker folder** and choose the folder with `worker.md` at its root. Review the worker ID and the Markdown files under `skills/` and `tools/`. Optionally select **Show in Worker Chat**, then select **Add worker folder to draft**.
- To upload an individual Markdown or YAML file, select **Upload source file** and review its destination. For a shared skill, choose **Factory skill**.

Choose **Save changes** to validate and activate the draft. Keep reusable instructions in the factory and task-specific material in the thread. [Worker and spec setup](docs/operations.md#create-a-worker-or-attach-a-specification)

![Factory Studio showing a blueprint revision in the visual editor](docs/assets/factory-studio.png)

## Example — add a release reviewer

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

## Run and deploy

Use hosted or local models, scheduled event intake, approved tools, and optional Docker verification. A completed approved change can be delivered as a draft pull request for an opted-in GitHub project. ProcessRig uses its own operator login. Eligible ChatGPT plan inference uses an externally authorized access token provisioned on the host. [ChatGPT plan setup](docs/operations.md#use-an-authorized-chatgpt-plan-token)

In **Factory**, open **Automations** to schedule work, **Tools & skills** to see its capabilities, and **Runtime** to check configuration. **Settings** holds shared provider credentials, the Composio project key, and the GitHub access token and project destinations. [Operations](docs/operations.md#navigate-the-workspace)

Validate the checkout in CI with `npm ci`, `npm run validate`, `npm test`, and `npm run build`. The control plane owns one local SQLite data directory. Run ProcessRig under systemd to start at boot and recover automatically after a crash. [systemd deployment](docs/systemd.md) · [Operations](docs/operations.md) · [Enterprise evaluation](docs/enterprise.md) · [Release notes](docs/release-notes.md)

[Apache License 2.0](LICENSE) · [Security policy](SECURITY.md). Vendored references retain their own licenses.
