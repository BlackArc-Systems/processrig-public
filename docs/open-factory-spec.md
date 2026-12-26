# Open Factory Spec compatibility

Open Factory Spec (OFS) defines a factory's workers, workflow, execution settings, intake, and evaluation in YAML and Markdown. ProcessRig implements that format as a self-hosted runtime. A factory definition describes the system that does the work. OpenSpec provides the proposal, design, requirements, and tasks for an individual software change. [Warp’s OFS announcement](https://www.warp.dev/blog/introducing-the-open-factory-spec-an-open-specification-for-software-factories) · [OpenSpec](https://github.com/Fission-AI/OpenSpec)

ProcessRig validates files against the public `0.2.0` schemas from upstream commit `131a6e04ef01c287967a0470a55a9cf48b05b907`. Warp's example repository also includes definitions for its `v1alpha1` runtime schema. When adapting an example, check the public schema and the execution settings before importing it. [Upstream specification at that commit](https://github.com/warpdotdev/open-factory-spec/blob/131a6e04ef01c287967a0470a55a9cf48b05b907/SPEC.md) · [Vendored specification](../reference/open-factory-spec/SPEC.md) · [Upstream repository](https://github.com/warpdotdev/open-factory-spec)

The compatibility ledger lists the runtime behavior and operator boundaries for each specification section. [OFS compatibility ledger](ofs-compatibility-ledger.md)

## Start with a local factory

A small factory needs `factory.yaml` and a worker definition. For this example, create the following files in the same directory tree.

```yaml
# factory.yaml
schemaVersion: "0.2.0"
name: Release review
repositories: []
workerDefaults:
  model: auto
blueprint:
  worker: reviewer
  start: {to: review}
  stages:
    review:
      worker: reviewer
      prompt: Review the release notes against the acceptance criteria in the request.
      outputs: A list of verified criteria and open gaps.
      gates:
        accept:
          prompt: Is the review ready for handoff?
          outputs: Approval or rejection with notes.
      to: end
```

Save this file as `workers/reviewer/worker.md`.

```markdown
---
workerRole: foreman
description: Reviews release evidence.
---
Compare each acceptance criterion with the available evidence.
Record missing evidence and proposed next steps.
```

Run the CLI against the directory or open **Factory → Blueprint & files → Import factory** and select the folder that contains `factory.yaml`. Inspect the generated graph before starting a run. Demo mode uses scripted workers. To execute the real worker instructions, assign a model in **Factory → Worker models** or provide a default model for its provider. [Model setup](operations.md#configure-model-backed-work)

```sh
npm run validate -- /path/to/local-factory --json
```

The bundled coding factory assigns three stages to Plumb, Rivet, and Folio. It includes a Node runner, a disabled webhook template, a handoff skill in Folio's worker directory, a change evidence scorer, and a release notes benchmark suite. [Bundled factory source](../factories/minimal/)

## What the files describe

| OFS resource | What it describes |
| --- | --- |
| `factory.yaml` | Set the factory name, defaults, and optional inline workflow. Save an edit to activate a revision for new threads. |
| `workers/<id>/worker.md` | Put worker settings between YAML frontmatter fences and role instructions in the Markdown body. Every factory has one foreman, who also owns the blueprint when present. |
| Blueprint scopes and gates | A leaf runs a worker prompt. A nested scope runs its own stages. Routes stay within their scope, and global stage IDs let automations target stages directly. A gate pauses at an operator decision. |
| Skills and stage prompt files | Put reusable instructions in `skills/**/SKILL.md` or worker-specific instructions in `workers/<id>/skills/**/SKILL.md`. A worker's skill takes precedence over a factory skill with the same name. Reference external stage prompts under `stages/`. |
| Automations | Put the trigger and target in frontmatter and the task instructions in the body. |
| Runners | Declare the environment a named worker or automation expects. |
| Webhooks | Declare an inbound event source and reference a server-managed secret. |
| Scorers and benchmarks | A scorer classifies actual output against a rubric. A benchmark replays defined tasks to compare configurations. |
| Shared imports | Select reusable components from operator-registered Git sources. The factory records which commit and components it resolved. |

A factory without a blueprint can delegate through its workers. A worker's `spawnableBy` list names the workers allowed to delegate to it. For a regular worker, omitting the list allows the foreman to delegate. Use `[]` to disable delegation to that worker. Blueprint factories take staffing and delegation from their workflow graph.

## Reuse components from a Git source

Map the source repository identity to the path of a local Git repository on the ProcessRig host. This `.env` entry makes `github.com:example/workflows` available to import declarations.

```sh
BSF_OFS_SHARED_SOURCES='{"github.com:example/workflows":"/srv/git/workflows.git"}'
```

Save a file such as `imports/release.yaml` in the consuming factory. This example selects `workers/release-reviewer/worker.md` at a source tag named `v1.0.0`.

```yaml
source: github.com:example/workflows@v1.0.0
workers:
  include: [release-reviewer]
```

In YAML, refer to the selected worker as `release/release-reviewer`. An in-place override lives at `workers/@release/release-reviewer/worker.md`. Use a commit SHA for an explicit reproducible source. A branch wins when a branch and a tag share a name. With the ref omitted, ProcessRig uses the registered repository's `origin/HEAD`, then its local `HEAD`. The resolver reads committed files from registered local Git sources without fetching or reading working-tree edits. [Upstream shared components](../reference/open-factory-spec/SPEC.md#41-shared-factory-components)

Imports support workers, runners, automations, scorers, settings, blueprints, and skills. Use `bundles` to select a named group from the source export manifest. A selected blueprint or settings block takes effect through `extends`. Imported blueprints can be customized with supported prompt parameters, worker staffing, and gate overrides. Warp-hosted catalogs and shared model routers require a runtime that implements those services.

In an editable factory, open **Factory → Imports → Add import**, enter the alias, and select **Create import file → Add file**. Edit the generated YAML in **Blueprint & files**, then select **Save changes**. The Imports page shows the resolved commit and component source paths. Select **Add local override** next to a component to open its canonical local file.

A saved editable revision keeps its resolved commits across server restarts. Use **Refresh refs** in Imports to resolve updated branches and activate a new revision. Saving source also resolves the declared refs again. For a factory managed directly on disk, use explicit commit SHAs if startup must resolve the same sources every time.

To validate using the server's `.env` registrations from the ProcessRig checkout, run the CLI with that environment file.

```sh
node --env-file-if-exists=.env apps/cli/src/index.mjs validate /path/to/local-factory --json
```

## ProcessRig extensions

Keep runtime-specific settings under `x-blackarc`. ProcessRig uses extensions for direct worker chat, per-factory project and tool bindings, configured event feeds, and parallel stages. Register endpoints and credentials on the host or in the applicable Settings panel. [Operations](operations.md)

For a parallel scope, put `x-blackarc.parallel: true` on a nested stage and set its child stages' exits to `end`. A child can declare a sibling dependency with `x-blackarc.needs`. Ready branches work in separate copies of the workspace. A join reports overlapping paths as a conflict. Put approvals on the enclosing scope so the review takes place after successful joins. [Parallel branches](operations.md#parallel-branches)

## Attach local repositories

Register local Git repository paths in `BSF_PROJECTS`. For repositories declared in `factory.yaml`, map their OFS identities to those project IDs with `BSF_OFS_REPOSITORIES`. This `.env` entry maps owner `example` and repository `release-notes` to the registered project `notes`.

```sh
BSF_OFS_REPOSITORIES='{"github.com:example/release-notes":"notes"}'
```

When a factory lists multiple forges, specify each repository's `codeForge`. `requiredRepos` entries in worker or automation frontmatter must resolve to a repository declared by the factory. ProcessRig prepares eager and required repositories from the configured local Git sources for model-backed work. A deferred repository is prepared when required or selected at launch. An explicit repository needed by an effective hook is also prepared. The primary workspace is writable and produces the patch. Prepared secondary repositories are available to worker file-reading tools. [Register repositories](operations.md#register-repositories)

## Choose an execution environment

Put a named environment in `runners/<id>.yaml` and reference its ID with `runner` in the worker frontmatter or `workerDefaults` in `factory.yaml`. This example uses a local Docker image for the worker's `verify` tool.

```yaml
# runners/node-local.yaml
description: Isolated Node verification
platform:
  os: linux
  linux:
    dockerImage: node:22-bookworm-slim
instanceShape: { vcpus: 2, memoryGb: 2 }
setupCommands:
  - node --version
```

Pull the image on the ProcessRig host and approve it in `BSF_RUNNER_IMAGES='["node:22-bookworm-slim"]'`. The existing `BSF_RUNNER_IMAGE` also approves that one image. The image needs `/bin/sh` and GNU `tar`. ProcessRig copies the workspace into a disposable local Linux container as an archive capped at 32 MiB. Setup commands run in that private copy before verification, with networking disabled. ProcessRig caps a named runner at 16 vCPUs and 32 GB of memory. The standalone remote runner is an instance default for requests without a named runner. macOS, Windows, computer-use capability, and private registry credentials expressed in runner files require a different runtime. [Verification runner](operations.md#verification-runner)

## Receive an authenticated webhook

Save the ingress definition as `webhooks/release-request.yaml`.

```yaml
secretName: release_intake
authMode: token
deliveryIdHeader: X-Delivery-Id
x-blackarc:
  contextPath: release.summary
```

Set `BSF_WEBHOOK_SECRETS='{"release_intake":"RELEASE_INTAKE_TOKEN"}'` on the ProcessRig host. Set `RELEASE_INTAKE_TOKEN` separately to a secret at least 24 characters long. Then add `automations/review-intake/automation.md`.

```markdown
---
displayName: Review requested release
stage: review
triggers:
  - provider: webhook
    event: received
    filter:
      source: release-request
      release.ready: true
---
Review the release evidence and report open acceptance criteria.
```

Send JSON to `POST /api/v1/webhooks/<factory-id>/release-request` with `Authorization: Bearer <secret>` and a stable `X-Delivery-Id`. This automation only matches payloads with a Boolean `true` at `release.ready`. `contextPath` selects one string field for the run's context. A stage target runs that stage and any nested stages, then ends. To launch a whole named workflow instead, set `x-blackarc.blueprintId` in place of `stage`.

The endpoint supports bearer tokens, `?token=` for URL token mode, and `github` or `hmac-sha256` signature modes using `X-Hub-Signature-256` over the raw request body. The GitHub scheme requires `X-GitHub-Delivery` by default. Signed requests are deduplicated by the authenticated body bytes, so changing an unsigned delivery header does not start another run. Use a narrowly scoped HTTPS reverse proxy route to expose external intake. The owner-only gateway does not publish webhook endpoints. [Deployment](systemd.md)

## Control access and delivery

In `factory.yaml`, set `x-blackarc.governance.requireSpecApproval: true` to require a spec-driven blueprint with an unconditional first-stage gate and block launching other workflows or standalone chat. Set `x-blackarc.governance.allowAutomaticDelivery: false` to disallow the factory's automatic GitHub delivery setting. Manual publishing still requires an eligible thread and a configured destination. The **Governance** page shows the declared policy and recorded audit events for the selected factory.

Use `x-blackarc.governance.protectedPaths` to prevent worker write and delete tools from changing selected repository paths. Use relative paths such as `LICENSE` for a file or `policy` for a directory and its descendants.

Factory and worker `networkPolicy` entries limit eligible MCP, Composio, and custom HTTP tool endpoints. A worker must satisfy both policies. The factory policy also applies to automation feeds, tool polls, and GitHub delivery. List literal hostnames or IP addresses in `allowedHosts` and `deniedHosts`. An empty policy blocks those integrations. Docker verification has its own network isolation. Worker and scorer inference use the host's configured model endpoints, which are exempt from this policy.

Runs requesting an unsupported hook format, worker secret injection, or an external harness stop with a policy error. Bind service credentials through the configured connections. [Operator settings](operations.md)

### Enforce a hook before tool use

Declare `hooks` at factory, worker-defaults, or worker level. A worker's hook list replaces its defaults. Factory-level hooks are always appended. Set `format: processrig` to use the native hook profile. Each source points to a directory containing `policy.json`. For a host directory, add its canonical absolute path to the `BSF_OFS_HOOK_DIRS` JSON array. For a repository directory, use a relative path and commit its policy file. ProcessRig reads it from the prepared checkout's `HEAD`. It prepares repositories referenced by hooks before running workers, including hooks declared with `allowDeferred`. [Upstream hook requirements](../reference/open-factory-spec/SPEC.md#hook-sources-and-enforcement)

```json
{
  "version": 1,
  "preToolUse": [
    { "tool": "write_file", "pathPrefix": "docs/approved", "effect": "deny" }
  ]
}
```

The `preToolUse` event matches an exact tool name and, if provided, a repository-relative path prefix. `allow` cannot override `deny`. An `ask` rule denies the tool call because this profile has no interactive hook-approval interface. Set `onAsk: fail_run` to stop the run as well. An unreadable or invalid strict source stops the run before the affected worker executes. A non-strict source records a diagnostic.

## Evaluate a factory

Use scorers to rate output from a real thread. Use benchmarks when you want to run the same test cases with different worker model configurations. Both are stored with the factory source and produce results you can inspect after a run.

To evaluate the `review` stage in the starter factory, add `scorers/release-quality/scorer.md`.

```markdown
---
name: Release review quality
stages: [review]
passingScore: 0.75
labels:
  - value: complete
    score: 1
    description: Every criterion is tied to evidence or identified as unresolved.
  - value: incomplete
    score: 0
    description: One or more criteria lack a disposition.
---
Compare the review with the request. Check whether the output addresses every
acceptance criterion and identifies where the evidence is insufficient.
```

Each scorer targets workers, stages, or the whole task. A judge uses the Markdown rubric and picks one of the configured labels. Set `scorerDefaults.model` in the factory or `model` in an individual scorer to choose the judge model independently. For a scorer based on recorded verification commands, set `x-blackarc.method: verification` in its frontmatter. A verification scorer uses observed exit codes. Eligible model-backed threads score automatically on completion according to the scorer's `samplingRate` percentage. Set it to `0` for manual scoring only. To score a completed thread manually, open **Evaluation → Scores**, select the scorer and thread, then select **Score thread**.

Add a benchmark under `benchmarks/<id>/suite.yaml` and put each listed task under `benchmarks/<id>/tasks/<task-id>.yaml`. Give the suite one target (`worker`, `stage`, or `scopeMode: task`) and give each task a `title`, `prompt`, and `successCriteria`. A stage target includes its nested stages. A task benchmark runs the declared workflow or starts with the foreman when the factory has no blueprint. Each configuration can override a worker's model.

If a task depends on repository contents, pin each repository's exact starting commit in `startingRepoRefs` and register a local mapping for it. Each task can pin up to eight repositories. The first pinned repository is the primary workspace. The others are available for reading. `x-blackarc.projectId` specifies the first project when needed. Each task and configuration combination is one trial, and each suite can contain up to 48 trials. [Evaluation format](../reference/open-factory-spec/SPEC.md)

Start a suite in **Evaluation → Benchmarks** with **Run benchmark**. Workflow benchmark runs stop at human approval gates. Benchmark trials run against isolated workspaces and keep GitHub publishing and external worker integrations disabled. A hosted judge or worker model receives the trial inputs sent to that provider. Use a local provider when those inputs must stay on your infrastructure. [Model setup](operations.md#configure-model-backed-work)
