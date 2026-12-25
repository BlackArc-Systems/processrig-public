## Context

Threads already pin a validated factory definition and retain worker output, approval decisions, trace events, and a Git patch. The runtime now needs to preserve those review and recovery properties as execution branches, verification moves across hosts, and a completed change reaches a code host.

## Goals / Non-Goals

**Goals:** Validate and execute local scoped graphs, record route decisions, give demo runs predictable behavior, move optional Docker verification off the control-plane host, and publish eligible changes only when an operator requests delivery. Let operators run multiple factories with independent definitions, access policies, and intake rules.

**Non-Goals:** Resolving shared OFS imports, accepting dynamic runner or GitHub destinations from worker output, and automatically merging pull requests.

## Decisions

1. **Resolve transitions within their enclosing scope.** Composite stages enter their declared start, and an inner end returns control to the composite's parent transition. Validate targets before accepting the factory and bound execution so revisits cannot hold the queue indefinitely.
2. **Keep semantic decisions in the execution record.** Use the configured model for natural-language conditions in model-backed runs. Validate the decision against the named choices. Script deterministic demo decisions so a local demonstration is reproducible.
3. **Send a disposable snapshot for remote verification.** The control plane sends the current workspace for the check to the configured runner. The runner authenticates the request, executes the command in its locally configured isolated Docker environment, and returns evidence to the same thread. Verification artifacts stay separate from source edits.
4. **Require explicit GitHub delivery opt-in.** Resolve the repository and base from the registered project. Publish an eligible completed change from an operator action or when the factory explicitly enables automatic delivery. Use the server's configured credential, record the draft pull request URL on the thread, and retain the patch as a review artifact and recovery path.
5. **Save factory definitions as revisions.** Validate candidate OFS files before activating them. Persist the accepted manifest, prompts, and local skills. Associate new work with the selected revision so an edit does not change an in-flight thread.
6. **Resolve tool access on the server.** Apply factory allowlists to built-in, registered HTTP, and Composio calls at execution time. Keep connection credentials in server configuration and keep the worker's access scoped to the selected factory.
7. **Route automatic requests through existing intake.** Resolve each schedule or authenticated trigger to a factory and enqueue a durable thread through that factory's normal lifecycle.
8. **Keep request evidence separate from generated files.** Validate and retain supported attachment text with the request so workers can use it as evidence. Collect finished files from the workspace's `deliverables/` directory for individual download.

## Risks / Trade-offs

- **Semantic ambiguity** can lead to an unexpected route. Expose the chosen route in activity and validate that it exists in the active scope.
- **Snapshots carry source code.** Restrict access to the configured runner and enforce bounded request and execution sizes.
- **GitHub operations can fail partway through.** Keep delivery state observable and retain the original patch.
- **Factory edits can affect several entry points.** Validate before activating a revision and carry factory identity through manual and automatic intake.
