# ProcessRig operations

The ProcessRig control plane runs on one host. Install Node.js 22.13 or later, npm and Git. Verification uses Docker on the control-plane host or on a separate runner.

## Start the application

From the repository root:

```sh
npm ci
npm run validate
npm run build
npm start
```

The server listens on loopback by default. Without a model provider, it runs in demo mode and uses scripted workers. [Open the local workspace](http://127.0.0.1:7310)

Use `GET /healthz` to check whether the service is responding. To validate a different factory or get machine-readable validation output, use `npm run validate -- /path/to/factory --json`.

For startup at boot and automatic crash recovery, use the workstation installer or system units. [systemd deployment](systemd.md)

## Navigate the workspace

Start a workflow in **Overview** and follow its stages under **Threads**. For a direct conversation, open **Worker Chat**, choose a worker from the active factory, and select **Send**. Open an earlier thread under **Past conversations** to continue it.

**Factory** opens Factory Studio. Use **Blueprint & files** to edit the workflow or import source, **Worker models** to assign models, **Automations** to schedule work, **Tools & skills** to inspect tools and bind MCP connections, and **Runtime** to see the active definition, execution mode, runner status, and available repositories.

**Settings** manages instance-wide **Provider credentials**, **Composio**, and **GitHub**. Worker assignments, tool bindings, and the delivery policy belong to the factory definition.

## Configure model-backed work

Set `BSF_PROVIDERS` in a local `.env` file at the repository root. Each entry is a named profile, so one factory can use multiple endpoints. The following example uses Ollama for Rivet and Folio and Anthropic for Plumb. Load `qwen3:8b` in Ollama and replace the Claude model placeholder with an ID available to your account. [Ollama model](https://ollama.com/library/qwen3:8b)

```dotenv
BSF_PROVIDERS='{"local":{"type":"openai","label":"Ollama","baseUrl":"http://127.0.0.1:11434/v1","defaultModel":"qwen3:8b"},"claude":{"type":"anthropic","label":"Anthropic","apiKeyEnv":"ANTHROPIC_API_KEY"}}'
BSF_DEFAULT_PROVIDER=local
BSF_PROVIDER_PLUMB=claude
BSF_MODEL_PLUMB=your-claude-model-id
BSF_MODEL_RIVET=local:qwen3:8b
BSF_PROJECTS='{"sample":"/srv/git/sample"}'
```

Set `ANTHROPIC_API_KEY` in the control-plane environment for this example. Remove the `claude` profile and Plumb overrides to run all three roles with the local default.

### Choose an adapter

| Profile type | Protocol and typical endpoints |
| --- | --- |
| `openai` | Chat Completions for OpenAI and compatible local servers or gateways. [OpenAI](https://developers.openai.com/api/reference/resources/chat) · [Ollama](https://docs.ollama.com/api/openai-chat-completions) · [vLLM](https://docs.vllm.ai/en/latest/serving/online_serving/) · [LM Studio](https://lmstudio.ai/docs/developer/openai-compat) |
| `openai-responses` | Responses API for OpenAI and gateways that implement the Responses function-call protocol. [OpenAI Responses](https://platform.openai.com/docs/api-reference/responses) |
| `chatgpt-plan` | Eligible Responses API inference with an authorized Sign in with ChatGPT access token supplied on the host. [OpenAI models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) |
| `anthropic` | Anthropic Messages API. [Anthropic Messages](https://platform.claude.com/docs/en/api/messages/create) |
| `gemini` | Gemini Developer API with native function calling. [Gemini function calling](https://ai.google.dev/gemini-api/docs/function-calling) |

For gateways such as OpenRouter, LiteLLM, or Groq, use `openai` with the gateway's Chat Completions base URL, credential variable, and model IDs. Use a model that supports function tools for workers that need repository access or verification. [OpenRouter](https://openrouter.ai/support/) · [LiteLLM](https://docs.litellm.ai/docs/simple_proxy) · [Groq](https://console.groq.com/docs/openai)

Profiles take a protocol `type` and optional `baseUrl`, `label`, `apiKeyEnv`, `models`, `defaultModel`, and `maxOutputTokens`. Use a base URL such as `http://127.0.0.1:11434/v1` without the model operation suffix. The built-in provider endpoints default to `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `GEMINI_API_KEY` as appropriate. Chat Completions profiles can set `tokenField` to `max_tokens` or `max_completion_tokens` for endpoint compatibility.

### Assign models to workers

A worker can select its own profile through `model: "profile-id:model-id"` or `x-blackarc.provider` together with a plain `model` value in its frontmatter. This takes priority over role environment settings. For the bundled roles, `BSF_PROVIDER_PLUMB`, `BSF_PROVIDER_RIVET`, and `BSF_PROVIDER_FOLIO` select a profile, and the corresponding `BSF_MODEL_*` variables select a model. A qualified role model also selects its profile. A model ID like `qwen3:8b` stays intact when `qwen3` is outside the configured profile list.

Existing environment overrides with the `ASTRA`, `SOL`, and `LUNA` suffixes also apply to Plumb, Rivet, and Folio respectively. If both names are configured for the same setting, the new name takes precedence for the new worker.

An unqualified worker uses the role provider or the default profile, then resolves its model from the role override, the worker's model, or that profile's `defaultModel`. To keep a model assignment in the factory definition, put it in the worker's Markdown frontmatter.

```yaml
---
workerRole: custom
model: "local:qwen3:8b"
---
```

Open **Factory → Worker models** to inspect worker assignments and use **Discover models**. The catalog starts with the profile's optional `models` list and `defaultModel`. In an editable factory, **Assign model** saves the selected worker, provider, and model as a new factory revision. The control plane defines provider profiles, and **Settings → Provider credentials** manages API keys for eligible profile templates. New threads pin their resolved provider, model, and endpoint identity.

Single-endpoint setups can continue to use `BSF_MODEL_BASE_URL`, `BSF_MODEL_API_KEY`, and the role model variables. That endpoint becomes the `legacy` profile. When no default is specified, the runtime prefers `legacy` if present and otherwise uses the first profile.

<a name="manage-api-credentials-in-studio"></a>

### Manage provider credentials

Open **Settings → Provider credentials**, select **Add credential**, choose OpenAI, Anthropic, or Gemini, and enter your provider API key. Review the default model ID and change it if your account uses another model. Server-configured profiles with HTTPS or loopback HTTP endpoints can also serve as templates. The connection inherits the template endpoint and appears under **Factory → Worker models**. On a clean install, the first managed key enables model-backed work for new threads. You can replace or remove managed keys in Settings. Use **Discover models** to verify provider access. [OpenAI API billing](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform) · [Claude API billing](https://support.claude.com/en/articles/9876003-why-is-claude-api-usage-billed-separately-from-my-paid-claude-plan) · [Gemini API keys](https://aistudio.google.com/docs/get-started#get-api-key)

The control plane stores managed keys in `provider-credentials.json` and uses `provider-master.key` to decrypt it. Both files live under `BSF_DATA_DIR` with owner-only permissions. Back them up together using the same protection as service credentials. For a connection based on a server-configured template, removing that template or changing its endpoint deactivates the connection until its configuration is restored or updated.

For Claude, sign in to the Claude Console, create a developer API key, and paste that key into the Anthropic profile. Claude subscription authorization stays in Anthropic's own clients. [Claude Console API keys](https://platform.claude.com/settings/keys) · [Anthropic authentication policy](https://code.claude.com/docs/en/legal-and-compliance)

### Use an authorized ChatGPT plan token

For an eligible account, authorize plan inference using the official Sign in with ChatGPT flow from a supported client, following OpenAI's self-hosted transfer guidance if the control plane runs on another host. Store the issued access token in the trusted host environment as `BSF_CHATGPT_PLAN_ACCESS_TOKEN`, or set `apiKeyEnv` to another variable name. Keep authorization and token renewal with the client that owns the registration. [OpenAI self-hosted VM guide](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms)

```dotenv
BSF_PROVIDERS='{"chatgpt":{"type":"chatgpt-plan","label":"ChatGPT plan"}}'
```

The adapter uses the public OpenAI Responses endpoint and preserves the separate ProcessRig operator login. In **Factory → Worker models**, discover models for the profile and assign a model available to the authorized account. Verify the granted plan permissions before relying on the connection. [OpenAI plan scope and eligibility](https://developers.openai.com/siwc/token-sharing-open-source)

### Register repositories

Use a Git checkout with the intended base commit checked out. The service clones committed repository content for each thread. Choose a fresh workspace to start from an empty Git repository.

| Variable | Purpose | Default |
| --- | --- | --- |
| `BSF_HOST` | HTTP bind address | `127.0.0.1` |
| `BSF_PORT` | HTTP port | `7310` |
| `BSF_DATA_DIR` | Directory for SQLite data and thread workspaces | `.blackarc` |
| `BSF_FACTORY_DIR` | Directory containing `factory.yaml` and the worker definitions | `factories/minimal` |
| `BSF_PROJECTS` | JSON object mapping project IDs to local Git repository paths | `{}` |
| `BSF_CONCURRENCY` | Maximum concurrent worker stages, from 1 to 16 | `2` |
| `BSF_PARALLELISM` | Maximum concurrent branches within a parallel scope, from 1 to 8 | `3` |
| `BSF_TOKEN` | Shared operator token, at least 24 characters when configured | Unset |
| `BSF_SECURE_COOKIE` | Set to `true` when serving the workspace over HTTPS | `false` |
| `BSF_PROVIDERS` | JSON map of named model provider profiles | `{}` |
| `BSF_DEFAULT_PROVIDER` | Default profile ID | Legacy endpoint if set, otherwise first profile |
| `BSF_PROVIDER_PLUMB`, `BSF_PROVIDER_RIVET`, `BSF_PROVIDER_FOLIO` | Override the provider for a bundled role | Default profile |
| `BSF_MODEL_PLUMB`, `BSF_MODEL_RIVET`, `BSF_MODEL_FOLIO` | Override the bundled role model with a plain or profile-qualified ID | Worker model or profile default |
| `BSF_MODEL_BASE_URL` | Base URL for the legacy OpenAI-compatible profile | Unset |
| `BSF_MODEL_API_KEY` | Optional credential for the legacy profile | Unset |
| `BSF_RUNNER_IMAGE` | Docker image for local verification or the standalone runner | Unset |
| `BSF_RUNNER_URL` | Optional standalone runner base URL | Unset |
| `BSF_RUNNER_TOKEN` | Shared runner credential of at least 24 characters | Unset |
| `BSF_COMPOSIO_API_KEY` | Fallback Composio project API key for configured read-only tools | Unset |
| `BSF_HTTP_TOOLS` | JSON registry of HTTP tools factories can bind | `{}` |
| `BSF_MCP_SERVERS` | JSON registry of approved MCP endpoints and exact tool names | `{}` |
| `BSF_EVENT_SOURCES` | JSON registry of HTTP feeds and Jira Cloud searches | `{}` |
| `BSF_CODING_TEMPLATE_DIR` | Local factory source directory to offer as **Coding workflow** in the factory creator | Unset |
| `BSF_GITHUB` | Fallback JSON map of registered project IDs to GitHub repositories and base branches | `{}` |
| `BSF_GITHUB_TOKEN` | Fallback GitHub token for publishing draft pull requests | Unset |

The bundled definition uses `auto`, which resolves to the profile's default when a role model is unset. Store tokens and model keys in the process environment, a local `.env` file, or a secret manager.

## Verification runner

### Local verification

An operator can enable container-based verification by setting `BSF_RUNNER_IMAGE` to an image already available to the local Docker engine. The image must include `/bin/sh`, GNU `tar` and the tools needed by the projects it verifies. The following configuration uses `node:22-bookworm-slim` for basic Node commands.

```sh
docker pull node:22-bookworm-slim
```

```dotenv
BSF_RUNNER_IMAGE=node:22-bookworm-slim
```

The service account needs access to the Docker engine. Verification runs with the container network disabled, so bake dependencies into the image when checks require them. Workspace edits made inside the verification container are discarded. The thread's **Activity** view filters tools, verification, and model and routing events. Verification entries show the command, exit code, and captured output. **Run details** totals reported model tokens.

### Standalone runner

From a checkout on the verification host, make the chosen image available to its Docker engine. Include `/bin/sh` and GNU `tar` in the image. Set these values and run `npm run runner`.

```dotenv
BSF_RUNNER_IMAGE=node:22-bookworm-slim
BSF_RUNNER_TOKEN=replace-with-a-generated-secret
BSF_RUNNER_HOST=127.0.0.1
BSF_RUNNER_PORT=7311
BSF_RUNNER_CONCURRENCY=2
```

Set a matching `BSF_RUNNER_TOKEN` and the runner URL on the control plane. Use HTTPS between hosts and target the TLS endpoint in front of the runner. A same-host setup can use `BSF_RUNNER_URL=http://127.0.0.1:7311`. When configured, remote verification takes precedence over local verification.

Each check sends a tar snapshot of the current workspace, including pending edits, up to 32 MiB. The control plane needs `tar` to build the snapshot. The runner extracts it into a disposable workspace without Git metadata and runs the command with container networking disabled. The runner defaults to two concurrent checks, accepts values from 1 to 16, and returns HTTP 503 when all slots are in use.

## Access and data

For a non-loopback bind, the service requires `BSF_TOKEN`. Use HTTPS for remote access and set `BSF_SECURE_COOKIE=true` behind the TLS endpoint. The token grants operator access to the factory and its registered projects.

The browser session lasts 12 hours and expires when the service restarts. API clients can send the operator token in the `Authorization: Bearer` header. When configuring a reverse proxy, forward the public host and disable response buffering for `/api/v1/events` so the workspace receives live updates.

Back up the configured data directory while the service is stopped, or use a SQLite-aware backup for the database and also preserve its thread workspaces. The service uses SQLite in WAL mode. It supports one server process per data directory.

Each thread starts with a snapshot of its factory definition. Back up the factory revisions stored in the data directory alongside the thread database and workspaces.

Composio and GitHub settings saved in the browser use the owner-only encrypted `integration-credentials.json` in `BSF_DATA_DIR`. Back it up with `provider-master.key` to preserve those settings across a restore.

## Create and edit factories

Open **Factory → Blueprint & files**. Select **New factory** to start from a software, quoting, finance, engineering, V-model, agentic development lifecycle, or general work template. The default factory is read-only in the UI and reads from `BSF_FACTORY_DIR`. Edit that definition on disk, run the validation CLI, and restart the server to activate it.

To bring an existing definition, select **Import factory**. Choose **Factory folder** to preserve paths from a directory with `factory.yaml` at its root. Choose **Individual files** to select `factory.yaml` and its Markdown sources, then review and edit the destination paths. Enter a new **Factory ID**, select **Import and validate**, and use **Open factory** to activate it in the workspace. The source import accepts up to 120 supported UTF-8 files of 40,000 bytes each, with a 512 KB serialized bundle limit.

In an editable factory, **Upload worker folder** opens a folder picker for the directory with `worker.md` at its root. Studio keeps the relative paths of supported Markdown files in `skills/` and `tools/` and lists unsupported files separately. Check **Show in Worker Chat** to include the worker in the chat roster, then choose **Add worker folder to draft**. Use **Upload source file** for an individual Markdown or YAML file and **New source file** to start from a template. Select **Save changes** to validate the definition and activate a revision.

### Create a worker or attach a specification

A **worker** is a named AI agent role. Its file at `workers/<id>/worker.md` defines the job in Markdown and holds settings such as its role, display name, and model in YAML frontmatter. The stage supplies the assignment for that run. A **skill** is a reusable procedure a worker follows, such as a checklist for reviewing a quote. The worker can use a skill and call a tool during the same stage.

The bundled software factory defines Plumb (`plumb`) for planning, Rivet (`rivet`) for implementation, and Folio (`folio`) for handoff. The worker IDs are used in stage assignments and as `blueprintId` values for standalone runs. [Bundled factory manifest](../factories/minimal/factory.yaml)

For your own setup, create an editable factory, add your worker files, and assign them to stages in **Blueprint editor**. A factory has one `foreman` worker, named by `blueprint.worker`. Use `workerRole: custom` for an additional role unless you intend to replace the foreman. For workers created in **Source files**, add their IDs to `x-blackarc.standaloneWorkers` to make them available in **Worker Chat**.

Choose the upload location by how you want the file used.

| File | Where it goes | How ProcessRig uses it |
| --- | --- | --- |
| Worker folder | **Factory → Blueprint & files → Upload worker folder**, saved under `workers/<id>/` | Defines who does the work and preserves the worker's Markdown skills and tool instructions. |
| A reusable checklist or procedure | **Upload source file → Factory skill**, saved at `skills/<id>/SKILL.md` | **Register with this factory** lists the skill in `x-blackarc.skills`. Worker frontmatter can select a subset of the factory's skills. |
| Requirements, a brief, or data for a single request | Paperclip in the new-thread composer | Supplies evidence for one thread. An approved spec you already have can go here. Name it as the source of requirements in the request. |
| Instructions for one recurring stage | Import as `stages/<name>.md`, then reference it with `prompt: {file: stages/<name>.md}` | Gives the assigned worker the same assignment instructions each time the stage runs. |

In the software starter, the first stage uses your request and any attached requirements to draft an OpenSpec package. The implementation stage starts after approval and the workspace protects the approved package from later worker edits. A factory can use ordinary stages and gates with `x-blackarc.specDriven: false` to supply its own approval process.

### Review and revise a draft

At an approval gate, select **Review draft** to inspect the OpenSpec draft or changed text deliverables. Select a file, choose **Edit file**, and select **Save revision** to keep a new version. Use the revision selector to view older versions. If you want the worker to revise the draft, enter feedback at the gate and choose **Request changes**. When the worker returns, review the new version and explicitly approve it to advance. A failed revision returns to the previous draft.

The runtime applies the approved revision to the working copy before the next stage. The **Artifacts** panel retains review history and lets you preview or download completed text deliverables. The Git patch reflects the accepted files.

### Respond to a worker or retry a stage

When a model-backed worker calls `request_input`, the thread shows **Needs input** and releases its worker slot. Open the thread, read the question and reason, and provide a response, attach text files, or do both. Select **Send and resume**. The worker receives your response and continues in the same workspace. For a parallel scope, ProcessRig starts the scope again from its checkpoint and passes the response to the branch that requested it. Pending requests survive a service restart. Set up credentials in **Settings** and use the response to tell the worker when the resource is ready.

If a worker fails or is interrupted after the stage checkpoint is saved, inspect **Trace** and use **Failed attempt patches** to download the Git-visible changes, including available branch patches for a failed parallel layer. The main patch is relative to the original repository base. A branch patch is relative to the start of its layer. Select **Retry stage** to restore the checkpoint and restart the stage or parallel scope in the same thread. Earlier stage results and approvals remain available. Check any external actions that already ran before retrying, since restoring a workspace only restores local files.

Review revisions and GitHub delivery retain their own recovery paths. If a required lifecycle hook has already failed its parent, retrying the worker in the child thread does not reopen the parent. Failed runs created before stage checkpoints were introduced need a new thread.

### Set factory and worker scope

Set `x-blackarc.systemPrompt` in the manifest for instructions shared by all workers. Use inline text or a local file reference such as `{file: stages/system.md}`. Worker prompts and skills add role-specific instructions.

Use the manifest's `x-blackarc.tools` to limit workspace operations. Include `read_diff` explicitly when a reviewer needs the Git patch. Worker frontmatter can narrow the tool list and register its Worker Chat shortcuts with `x-blackarc.commands: [brainstorm, specify]`. Each command inserts a slash-prefixed prompt, so give the worker corresponding instructions or skills. Use `x-blackarc.skills` to supply relative Markdown skill paths and list selected paths in a worker's frontmatter when it needs only a subset.

For a workflow that plans before drafting its spec, enable `x-blackarc.specDriven` and choose a top-level `x-blackarc.specStage` with an unconditional approval gate. Earlier stages can inspect the workspace and report findings. The specification stage writes the OpenSpec files and later stages use the approved scope. Set a review stage's `x-blackarc.rejectTo` to a sibling stage to return rejected work for rework. Both settings are available in **Blueprint editor**.

Under **Factory → Tools & skills → Add runner script**, select a worker with an approved named Linux runner. Enter the executable and one argument per line. Each `{name}` placeholder is a separate string argument supplied by the worker. ProcessRig stores the definition under `x-blackarc.runnerTools` and adds the tool to the factory and worker allowlists. The executable must already be installed in the runner image or present in the workspace. The tool returns the exit code and bounded output. Use the worker's file tools to persist any results that should survive the disposable runner.

```yaml
x-blackarc:
  projects: [sample]
  tools: [list_files, read_file, write_file, verify]
  skills: [skills/review/SKILL.md]
```

The optional `x-blackarc.projects` list limits repository selection to the listed `BSF_PROJECTS` IDs. A fresh Git workspace is also available.

### Intake files and deliverables

Attach up to six CSV, TSV, TXT, Markdown, JSON, or YAML files with a combined limit of 48 KiB. Their text goes to the configured model endpoint as request evidence. The files stay with the thread and are separate from the source workspace. New or modified text files under `deliverables/` appear as individual downloads after completion, alongside the Git patch.

## Connect Composio

In **Settings → Composio**, select **Add key** or **Replace key**, enter the project API key, and select **Save key**. Saved keys take effect immediately and override `BSF_COMPOSIO_API_KEY`. Select **Remove key** to fall back to the server environment when configured. Provider authentication happens when ProcessRig uses the connection.

In **Factory → Blueprint & files**, open **Connected accounts and tool bindings**. Use **Create connection link** to authorize an account, or enter an existing connected account ID. Choose an allowed read-only tool, select **Add binding**, and save the factory draft. The same bindings can be set in `x-blackarc.composio`. The toolkit and active account must match the tool. Include `userId` if the connection requires it, and set `version` if you want to pin the tool definition. [Composio authentication](https://docs.composio.dev/reference/v3/authentication) · [Connected tool execution](https://docs.composio.dev/reference/api-reference/tools)

```yaml
x-blackarc:
  composio:
    - slug: GITHUB_GET_A_REPOSITORY
      connectedAccountId: ca_example_account
```

The ProcessRig allowlist covers selected read actions for GitHub, Jira, Linear, and Slack. Jira bindings can fetch an issue or project. The built-in Jira search event source handles polling by JQL. The factory API's `GET /api/v1/factories/:id/connections` response lists the supported tool slugs and the accounts bound to that factory.

### Use Composio email for quote intake

1. Create a **Quoting** factory. Connect a Composio project in **Settings → Composio**, then authorize the Gmail account in the factory's **Tools & skills** tab.
2. Bind `GMAIL_FETCH_EMAILS`. To let an intake worker retrieve the body of a matched message by ID, also bind `GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID`. Use a dedicated mailbox or apply an RFQ label. [Composio Gmail scopes and setup](https://docs.composio.dev/toolkits/gmail)
3. In **Automations → New schedule**, choose **Poll Gmail · Search email**, enter a Gmail search such as `label:rfq newer_than:7d`, and select **Quote request**. Choose a repository if it supplies a cost catalog or quote tools. Use **Run now** to confirm the result. ProcessRig deduplicates by message ID per automation.
4. Supply cost evidence through an approved tool, repository, or file attachment. Review the customer draft separately from the internal costs and margin. Approve it for handoff or return it for corrections. The quote and internal report are downloadable artifacts.

The Gmail actions are read-only. They fetch email for intake and leave customer delivery to the operator.

## Register an HTTP tool

Use `BSF_HTTP_TOOLS` to register fixed HTTPS or loopback HTTP endpoints on the control plane. Each entry defines the endpoint URL, a description for the worker, and a JSON Schema describing its argument object. Set `tokenEnv` to the name of an environment variable if the endpoint requires a bearer credential. The control plane validates arguments, sends a JSON POST, and returns the bounded JSON response to the worker.

```dotenv
BSF_HTTP_TOOLS='{"quote_lookup":{"url":"http://127.0.0.1:7900/quote","description":"Look up a quote by ID","parameters":{"type":"object","properties":{"id":{"type":"string"}},"required":["id"],"additionalProperties":false},"tokenEnv":"QUOTE_LOOKUP_TOKEN"}}'
```

Set `QUOTE_LOOKUP_TOKEN` in the service environment for this example, then bind the tool in each factory that should use it. Workers see the registered tool as `http_quote_lookup`.

```yaml
x-blackarc:
  customTools: [quote_lookup]
```

## Connect an MCP server directly

Register a Streamable HTTP endpoint and its exact approved tool names in `BSF_MCP_SERVERS`. Use HTTPS or loopback HTTP. Set `tokenEnv` if the server requires a bearer credential. The configured token stays on the control plane. [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#streamable-http)

```dotenv
BSF_MCP_SERVERS='{"quotes":{"url":"http://127.0.0.1:7901/mcp","tokenEnv":"QUOTE_MCP_TOKEN","tools":["quote_lookup"]}}'
```

Set `QUOTE_MCP_TOKEN` in the service environment for this example. In **Factory → Tools & skills**, use **MCP connections** to select which host-approved tools the editable factory can use and save the bindings. The same bindings are available in YAML. ProcessRig validates calls against the tool's input schema. Tools must have read-only metadata unless the host explicitly grants that name in the profile's `allowWrites` list. [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

```yaml
x-blackarc:
  mcp:
    quotes: [quote_lookup]
```

## Schedule or trigger work

In an editable factory, open **Factory → Automations → New schedule**. Choose a workflow, feed, or allowed polling tool, choose a frequency and time zone, select a workflow or worker, and save. Select days with the checkboxes or use **Custom cron** for an advanced expression. **Edit timing** changes the schedule while preserving its action and instructions. Use **Run now** to dispatch an enabled rule or poll its source on demand. The schedule is saved as Markdown frontmatter under **Blueprint & files**.

Add a Markdown source file at `automations/<id>/automation.md`. The YAML frontmatter includes the OFS schedule and ProcessRig dispatch settings. The Markdown body supplies the request. The following example targets Folio at 9 a.m. Chicago time on weekdays.

```markdown
---
displayName: Prepare a status handoff
triggers:
  - provider: schedule
    event: cron_fired
    schedule:
      cron: "0 9 * * 1-5"
x-blackarc:
  enabled: true
  timezone: America/Chicago
  blueprintId: folio
---
Prepare a handoff from the current project context.
```

Use a five-field cron expression or a supported descriptor such as `@hourly`. `x-blackarc.timezone` defaults to UTC. Existing rules can set `everyMinutes` from 5 to 10,080 to use interval scheduling instead of cron. `projectId` optionally selects a registered repository. Use the blueprint ID for a workflow or role available in the selected factory.

For a webhook-only automation, use OFS trigger metadata such as `provider: webhook` and `event: received` without a schedule or interval. Configure `BSF_TOKEN` and use the operator bearer credential to call `POST /api/v1/factories/:id/automations/:automationId/trigger`. The JSON body accepts optional `context` and `eventId`. Reusing an event ID for the same factory and rule returns the existing thread.

### Start a run from a lifecycle event

A lifecycle hook belongs to the factory where the event occurs. It starts a separate run in that factory or another registered factory. To send a Folio draft for review, open an editable factory that exposes **Folio** in Worker Chat. Go to **Factory → Automations → New hook** and enter **Quality review**. Select **Stage completed**, choose **Folio** as **Source workflow**, and select its `work` stage. Choose the bundled factory as the **Target factory** and **Coding workflow** as **Workflow or worker**. Leave **Repository** on **Use target default**, select **Wait for the child to complete**, and enter `Review the draft sent with this event.` Check **Send source output to the target** and **Enable when saved**, then select **Save hook**. Start a new Folio conversation and follow the child link under **Waiting for required hooks**. Complete the child workflow, including its normal approval gate, to resume the parent.

The equivalent OFS automation is `automations/quality-review/automation.md` in the source factory. Omit `targetFactory` to run the selected target in the source factory.

```markdown
---
displayName: Quality review
triggers:
  - provider: processrig
    event: stage.completed
    filter:
      blueprint: folio
      stage: work
x-blackarc:
  enabled: true
  targetFactory: default
  blueprintId: coding-workflow
  waitForCompletion: true
  includeOutput: true
---
Review the draft sent with this event.
```

From **Stages**, select a stage and choose **Add hook** to prefill its workflow, stage, and completion event. Cross-factory references in uploaded source resolve at dispatch, so the target factory and workflow need to exist before the event fires.

In source files, use the event ID and the source factory's IDs for filters. The available fields are `blueprint`, `stage`, `worker`, `tool`, `gate`, and Boolean `ok`. Each configured field must match the event, and an omitted field matches any value. Events include run and stage transitions, gate decisions, revisions, model and tool calls, delegate runs, and pull request delivery. Edit rules with multiple triggers in **Blueprint & files**. To test a lifecycle-only rule, run a workflow that produces its event. [Lifecycle event catalog](../packages/automation/src/lifecycle.mjs)

- **Background hooks** start independent child runs and let the parent continue. **Required hooks** pause the parent without occupying a worker slot, even across a service restart. The parent resumes after every required child completes. A required child that fails, is rejected, is canceled, or cannot start causes the parent to fail. Canceling the parent or failing a required hook cancels its unfinished required children. Waiting is available for `thread.created`, `stage.completed`, `parallel.completed`, `gate.approved`, and `gate.rejected`.
- **Snapshots** keep the source rule fixed for its run. A same-factory child uses that run's factory definition. A cross-factory child uses the target's active definition at dispatch. Saving or pausing a rule affects new source runs.
- **Output** is optional. The child receives event metadata and up to 8,000 characters of source output when enabled for `stage.completed`, `parallel.completed`, or `thread.completed`. The parent retains the most recent six required child results as context, with up to 2,000 characters from each child's final output. The child uses its own selected project and workspace. Files and patches stay with the run that produced them.

A hook can run once along any parent-to-child chain, with up to four nested levels and 64 child runs per starting run. Benchmark threads do not dispatch lifecycle hooks.

Before-model and before-tool lifecycle events dispatch background runs. Use OFS pre-tool permission hooks to deny a worker tool call. [OFS permission hook configuration](open-factory-spec.md#enforce-a-hook-before-tool-use)

### Configure event sources

To connect Jira through the app, open **Settings → Jira**, enter the Jira Cloud site, account email, API token, and issue filter, then select **Test and save**. The test runs the read-only search and shows how many issues matched. In **Factory → Automations**, choose **Poll feed · jira-factory** to use the connection. Each imported run links back to its Jira issue. The encrypted settings hold credentials separately from the factory source.

Register feeds on the control plane with `BSF_EVENT_SOURCES`. Both source types require HTTPS or loopback HTTP. `tokenEnv` refers to the name of a server credential variable. A generic `json` source reads an array using HTTP GET. The default fields are `id`, `title`, and `prompt`. Use `itemsPath`, `idPath`, `titlePath`, `promptPath`, and `contextPath` to select fields by dotted paths.

```dotenv
BSF_EVENT_SOURCES='{"orders":{"type":"json","url":"http://127.0.0.1:7900/events","itemsPath":"items"},"jira-intake":{"type":"jira","url":"https://example.atlassian.net","jql":"project = OPS AND updated >= -7d","tokenEnv":"JIRA_API_TOKEN","emailEnv":"JIRA_EMAIL"}}'
```

A `jira` source uses the Jira Cloud enhanced JQL search, which reads issues visible to its credential. Use `emailEnv` together with `tokenEnv` for basic authentication, or only `tokenEnv` for bearer authentication. Give each event a stable ID. To process distinct revisions, set `revisionPath` to a stable version field such as Jira's `fields.updated`. [Jira Cloud search reference](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/#api-rest-api-3-search-jql-post)

Set `x-blackarc.eventSource` to a registered source ID in a scheduled automation. Each poll creates a thread for each new event or revision returned by that source.

An automation can also poll a factory-bound tool using `x-blackarc.poll` with a `kind` of `http`, `mcp`, or `composio`, an exact `tool` identifier, and optional `arguments` and field selectors. Use a registered HTTP tool ID with `automationSafe: true`, an MCP `profile/tool` name with read-only metadata, or an allowed Composio slug. Set `itemsPath` when the tool returns an object containing its event array.

## Publish a GitHub pull request

Register your local Git checkouts in `BSF_PROJECTS`. Open **Settings → GitHub**, select **Add key** or **Replace key**, and save the GitHub access token. Select **Edit destinations**, enter each selected project's `owner/repository` and base branch, and choose **Save destinations**. The base defaults to `main`.

Stored settings take effect immediately. **Remove key** restores the `BSF_GITHUB_TOKEN` fallback when configured. Saving destinations replaces the `BSF_GITHUB` map. **Use environment** restores that map independently of the token. If you manage these on the host, the following example registers the project and maps it to GitHub.

```dotenv
BSF_PROJECTS='{"sample":"/srv/git/sample"}'
BSF_GITHUB='{"sample":{"repo":"example/sample","base":"main"}}'
```

Grant the token read and write permissions for Contents and Pull requests on the mapped repositories. The checked-out commit used for the thread must belong to the target base branch's history. [GitHub token permissions](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)

Open a completed, approved workflow thread with changes and choose **Publish draft pull request** in Artifacts. ProcessRig publishes the exported patch to `blackarc/<thread-id>` and opens a draft pull request. A failure leaves the patch available and exposes a retry action. Branch creation can trigger the repository's usual CI. [GitHub pull request API](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request)

To publish eligible changes at completion in a factory, set `x-blackarc.githubDelivery: automatic` in its manifest. The default `manual` setting waits for the operator's Publish action.

## Author a blueprint

A stage can run a worker prompt or contain a nested scope with its own `start` and `stages`. Stage IDs are unique across the blueprint. A transition targets a sibling stage or `end`. Reaching `end` inside a nested scope returns control to the parent stage. Every stage needs a path from its scope's start and a possible path to its scope's end.

Use a string for an unconditional `to` transition, or an ordered list of `stage` and `when` pairs to let the routing model select the first condition that matches. A gate with a `when` condition opens when that condition matches. A transition with no matching condition stops the thread with an activity entry. In demo mode, the first transition wins and conditional gates always open. Use an unconditional transition for stages with a fixed next step.

For a spec-driven blueprint, set `x-blackarc.specDriven: true` and start with a single worker stage that has an unconditional approval gate. The runtime checks the OpenSpec package before opening the gate and protects approved artifacts from later worker edits.

### Parallel branches

Set `x-blackarc.parallel: true` on a nested scope. Its children are leaf stages that each use `to: end`. Use `x-blackarc.needs` on a child to name sibling prerequisites, and place approval gates on the enclosing scope. Independent branches run in isolated workspace copies up to `BSF_PARALLELISM`. A dependent branch sees the joined changes from earlier branches. Overlapping paths in the same group stop the join and appear in thread activity.

```yaml
assembly:
  worker: rivet
  start: {to: implement-main}
  x-blackarc: {parallel: true}
  stages:
    implement-main:
      worker: rivet
      prompt: Implement the main change.
      to: end
    draft-notes:
      worker: folio
      prompt: Draft the release notes in release-notes.md.
      to: end
    check:
      worker: rivet
      prompt: Verify the joined code and release notes.
      x-blackarc: {needs: [implement-main, draft-notes]}
      to: end
  to: end
```

## Supported factory surface

ProcessRig runs local Open Factory Spec 0.2.0 factories. Use the compatibility guide to check which declared resources have runtime support and how to configure named runners, webhook intake, governance, scorers, and benchmarks. The bundled coding blueprint uses OpenSpec to review the proposal, design, tasks, and spec changes before implementation. [Open Factory Spec guide](open-factory-spec.md)
