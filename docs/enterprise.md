# ProcessRig enterprise evaluation

ProcessRig runs a single control plane with a local SQLite data directory. Model endpoints and the optional Docker runner can run elsewhere. Use a deployment and credentials scoped to one trusted operator group. The application uses a shared operator identity, and access to model or tool configuration is instance-wide.

## Access and deployment

Use the supported systemd units to run the control plane and optional verification runner as supervised services. The deployment guide covers Linux service accounts, private Tailscale access, and recovery. [systemd deployment](systemd.md)

1. Run one control-plane process per `BSF_DATA_DIR` on local storage. Back up that directory, including factory revisions, workspaces, patches, and the SQLite database. Stop the service for a consistent file-level backup or use a SQLite-aware backup procedure. [SQLite WAL](https://www.sqlite.org/wal.html)
2. Terminate TLS at a reverse proxy. A proxy on the same host can reach the default loopback listener on port `7310`. Set `BSF_TOKEN` and `BSF_SECURE_COOKIE=true`, forward the public Host header, and disable response buffering on `/api/v1/events`.
3. Give external intake clients the operator bearer credential only if their access matches the trusted operator boundary. For a narrower perimeter, route triggers through a separately authenticated intake service and keep the operator credential in that service.
4. For remote verification, run the Docker runner on a separately controlled host, supply its own runner token, and connect the control plane over HTTPS. Its service account needs access to its Docker engine. [Verification runner setup](operations.md#verification-runner)

Browser sessions use HttpOnly and SameSite cookies, last 12 hours, and expire on restart. The API accepts the same operator token as a bearer credential. Session controls and factory tool allowlists operate at different boundaries. Factory allowlists restrict worker calls, while authenticated operators can manage all factories in that instance.

ProcessRig records thread activity and gate outcomes under a shared operator identity. Named audit attribution, per-user authorization, and SSO are separate evaluation requirements for regulated work.

## Data flow and permissions

| Destination | Data transferred | Credential and permission boundary |
| --- | --- | --- |
| **Control-plane data directory** | Factory revisions, prompts and attachments, workspaces, output, gates, and recorded activity | OS access to the deployment host and backups |
| **Model endpoint** | Task and worker context, supplied files, recent stage output, and tool outputs used by that worker | Server-side profile key or local endpoint. Choose a provider permitted to receive the work data |
| **Docker runner** | Current workspace contents and the verification command | Locally configured Docker image and runner credentials. Containers execute without networking and discard verification writes. [Docker container controls](https://docs.docker.com/engine/containers/run/) |
| **Composio, MCP, and HTTP tools** | Arguments requested by a worker or automation and the selected connected account context | Registered host endpoint and factory binding. Grant each connected account the scopes needed for its approved calls |
| **Event sources** | HTTP feed reads or configured Jira JQL search requests. Matching context is retained as thread evidence | Read access limited to the approved data returned by the source |
| **GitHub** | A reviewed patch published to a deterministic branch and a draft pull request for the configured project | Repository-scoped Contents and Pull requests permissions. Branch creation can trigger the repository's CI. [GitHub token permissions](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) |

Provider and connector configuration uses server-held credentials. Keep those credentials out of worker prompts, source files, uploaded attachments, and Git history. Scope the credential itself as well as the factory binding. A worker can still use a bound operation against any resource that operation and the credential permit.

Studio can create and rotate managed model credentials against host-approved endpoint templates. The API returns connection metadata with no secret fields. Managed credentials are encrypted on disk. Because the master key resides alongside the vault, the deployment account and a backup containing both files have access to the credential material. Protect each accordingly. [Managed provider credentials](operations.md#manage-api-credentials-in-studio)

Optional ChatGPT plan inference uses an externally authorized, host-provisioned access token. The deployment retains the ProcessRig operator identity. Manage plan consent, eligibility, and token renewal through the external approved client. [ChatGPT plan setup](operations.md#use-an-authorized-chatgpt-plan-token)

## Evaluation walkthrough

1. Start a demo instance and create a separate factory. Save an edit and verify the factory revision shown on new work.
2. Add a local model or a test provider. Verify worker selection, known-safe tool calls, and that stage activity reflects the provider and tool results.
3. Run an approved test repository through planning, implementation, verification, and handoff. Review the OpenSpec artifacts, patch, and any individual files.
4. Test an overlapping parallel edit with two branches. Confirm the workflow reports a conflict before continuing.
5. Configure a non-production source to return the same event twice. Confirm one thread is created for that event or revision. Test trigger access with and without credentials.
6. Restore a backup into a separate instance. Confirm the expected revisions, artifacts, and waiting approvals are available.

## Capacity and recovery

Use `BSF_CONCURRENCY` to bound active thread stages and `BSF_PARALLELISM` to cap concurrent branches in a parallel scope. Keep the SQLite state on one host and scale model serving and Docker verification separately. A restart resumes queued work and preserves waiting gates. In-flight work interrupted during shutdown is recorded as failed.

Use a service manager for process lifecycle, check `GET /healthz` for liveness, and monitor service logs, disk use, and failed stages or polls. The health check reports HTTP service availability. Test model credentials, runner connectivity, and integration access with representative workflows before restart or rollout. [Operations](operations.md)
