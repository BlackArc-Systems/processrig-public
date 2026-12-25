# BlackArc Software Factory: UX Specification

Version 1.0, 2026-12-24. Companion prototype: `prototype/index.html`.

This document tells the build team what to build. The prototype shows how it looks and moves. If the two disagree, this document wins for behavior and the prototype wins for visual detail.

Sources: `research/01-open-factory-spec.md` (Open Factory Spec 0.2.0, called OFS below), `research/03-prior-art-and-connectors.md`, `research/04-existing-factory.md`, `README.md`. The file `research/02-omp-harness.md` did not exist when this was written. Section 14 lists what to check when it arrives.

---

## 1. Design concept

**One line.** The person is a supervisor of many agents. The product shows every change as one line of work moving through the factory, and it only interrupts the person when a decision is needed.

**The signature element: the stage rail.** Every thread is drawn as a short rail of segments, one per blueprint stage. Finished stages are solid. The current stage carries the arc light (pale blue when an agent is working, amber when a person is needed, red when stopped, green when merged). The same rail appears in the inbox, the thread list, the thread header and as tokens on the blueprint map. A user learns it once and can read the state of the whole factory at a glance.

**Visual identity.** Blued steel and arc light. The dark theme is a blue-black slate, not pure black. One cool accent (arc blue) means "live or selected". One warm accent (amber) means "a person is needed". Red and green are used only for failure and success. The light theme is drafting vellum with blueprint ink. No gradients, no purple, no card shadows. Density is high and the page is calm: color is rare, so it carries meaning.

### 1.1 Design principles

1. **Threads, not chats.** The main object is a thread: one feature, bug or change. It owns one branch and one worktree, and it holds every run, gate, artifact, trace, score and cost. There is no chat page. Talking to an agent is an action inside a thread.
2. **Attention routing.** The home screen shows only what needs a person. Everything else is one click away but never shouts. No badges, sounds or popups for progress. Only a gate, a stop, or a review request raises the amber count.
3. **A story, not a log.** A thread timeline says what happened, why, and what is next, in plain sentences. Raw events live in the trace, two clicks away.
4. **Trust at a glance.** Four signals travel with every thread: confidence, risk, diff size, cost against budget. A person can decide where to look without opening anything.
5. **Two clicks to the truth.** Thread, then stage, then a single model or tool call. Never more than two clicks from a sentence in the story to the span that proves it.
6. **Evidence comes from the runtime.** Test results, exit codes and checks are captured by the runtime, not claimed by the agent. The UI marks which is which.
7. **Compare everything.** Two runs, two skill versions, two benchmark setups, two definition branches. Side by side, with differences marked.
8. **The factory is code.** Every setting change is a pull request to the factory repo. The UI makes that easy, but never hides it. Threads in flight keep the definition they started with.
9. **Keyboard first, mouse complete.** Every action has a key. Every action also works with a pointer or a thumb.
10. **Plain words.** A manager can read every screen. Engineers can drill down. Labels name what the user sees ("Waiting on you"), not how the system is built ("AWAITING_GATE").

### 1.2 Who uses it

| Person | Needs | Main screens |
|---|---|---|
| Supervisor (manager, product owner) | Know what needs them. Answer gates. See cost and progress. | Inbox, Threads, Thread story |
| Operator (engineer on call for the factory) | Steer, retry, fix stuck work. | Thread, Traces, Blueprint |
| Builder (factory engineer) | Tune skills, prompts, blueprint, models. | Traces, Skills and tools, Evaluate, Factory |
| Requester (anyone in Jira, Slack, ServiceNow) | Ask for work, answer questions where they already are. | Their own tool, plus the phone gate view |

---

## 2. Object model as the user sees it

Users see these nouns. The build team must use the same words in the UI, the API and the docs.

| Object | What the user is told | Key fields shown | Maps to |
|---|---|---|---|
| **Factory** | The whole setup: a folder of files in git. | alias, applied commit, validation state, repos | OFS tree, `factory.yaml` |
| **Thread** | One change. One branch, one worktree. Holds everything about that change. | id (T-212), title, origin, repo, branch, flow, position, state, 4 trust signals, owner | Runtime object (OFS has no run object) |
| **Run** | One attempt at one stage by one worker. A thread has many. | stage, worker, model, harness, try number, time, tokens, cost, score, trace link | Runtime; one trace per run |
| **Stage** | A step in the blueprint. | name, worker, prompt, gates, exits | OFS blueprint stage (leaf or scope) |
| **Gate** | A question the factory asks a person. The stage waits. | prompt, allowed answers, who answered, when, Stand-in suggestion | OFS `gates.<name>` |
| **Worker** | An agent role with a prompt, model and permissions. | name, role, model, harness, skills, write scope | OFS `workers/<name>/worker.md` |
| **Skill** | A reusable playbook a worker loads. Versioned. | name, versions, labels, used by, score per version | OFS `skills/**/SKILL.md` + registry |
| **Tool** | Something a worker can call (shell, edit, an MCP server, a runtime check). Versioned. | name, version, schema digest, used by, error rate | Runtime registry (`x-blackarc.tools`) |
| **Automation** | A rule: when this event happens, start or continue a thread. | trigger sentence, target, enabled, last fired | OFS `automations/<name>/automation.md` |
| **Connector** | A link to an outside tool (Jira, ServiceNow, Linear, GitHub, GitLab, Slack, Teams, webhook). | status, scope, health | Runtime + OFS `webhooks/` |
| **Scorer** | A judge with a rubric. Gives finished work a label and a score. | target, pass rate, pass mark, sample rate | OFS `scorers/<slug>/scorer.md` |
| **Benchmark** | A set of pinned tasks replayed under different setups to compare quality, cost and time. | suite, tasks, setups, trials, recommendation | OFS `benchmarks/<suite>/` |
| **Trace** | The full record of one run: every model call, tool call, token, cost, timing and decision. | span tree, attributes, scores | OTel GenAI spans + `blackarc.*` |

Relations the UI must make visible:

- Thread 1 to many Runs. Run 1 to 1 Trace. Trace 1 to many Spans.
- Thread 1 to many Gates, Artifacts, linked tickets, at most one open PR.
- Run is pinned to: definition commit, skill versions, tool versions, model, harness, runner image. These pins show on every run row and span.
- Skill version to Runs to Scores. This is the join that powers tuning.

### 2.1 Thread states (user words)

| State word | Color | Meaning | Internal |
|---|---|---|---|
| Queued, position N | grey | Waiting for a free slot | PENDING |
| Running | arc blue | An agent is working | RUNNING |
| Waiting on you | amber | A gate is open | AWAITING_GATE, AWAITING_DECISION |
| PR ready for review | amber | A PR is open. A person must review and merge. | COMPLETED, PR open |
| Stopped, decide | red | A failure or a cap was hit. A person must choose. | FAILED, cap reached |
| Asleep | grey | Paused or idle. Sandbox stopped, worktree kept. | hibernated |
| Merged / Closed | green | A person merged or closed the PR | done |

Every state has a reason line (one sentence). Example: "Stopped: verify failed 3 times, visit cap reached."

### 2.2 The Stand-in

Gates have a policy: `human`, `stand-in`, or `stand-in-then-human`. The Stand-in is an agent that answers routine gates the way the owner would. The UI rule: every Stand-in answer is visible in the thread story with its reason and confidence. Answers flagged as low confidence or hard to reverse (data model, public API, auth, new dependency, new infrastructure) open a real gate for a person, with the Stand-in answer shown as the suggested default.

---

## 3. Information architecture and navigation

```
+--------+---------------------------------------------------------------+
| Nav    | Status strip: page name | command bar | ambient factory state |
| rail   +---------------------------------------------------------------+
|        |                                                               |
| Inbox  |   Main view (one of 9 screens)                    Inspector   |
| Threads|                                                   or live     |
| Bluepr.|                                                   panel       |
| Traces |                                                   (per screen)|
| ------ |                                                               |
| Skills |                                                               |
| Evalu. |                                                               |
| Autom. |                                                               |
| Factory|                                                               |
| ------ |                                                               |
| Theme  |                              Drawer slides in from the right  |
| Keys   |                              for gates, artifacts, connectors |
+--------+---------------------------------------------------------------+
```

Navigation has two groups. The top group is for running work: Inbox, Threads, Blueprint, Traces. The bottom group is for improving the factory: Skills and tools, Evaluate, Automations, Factory. Settings and People sit under the user menu (later).

| Route | Screen | Key | MVP |
|---|---|---|---|
| `/inbox` | Inbox (home) | `g i` | MVP |
| `/threads` | Threads list and board | `g t` | MVP (list), board later |
| `/thread/:id/:tab` | Thread detail | from list | MVP |
| `/blueprint` | Blueprint map, live | `g b` | MVP (live view), edit later |
| `/traces/:id` | Trace explorer | `g r` | MVP |
| `/registry/:name` | Skills and tools | `g s` | MVP (skills), tools later |
| `/eval/bench`, `/eval/scorers` | Evaluate | `g e` | Scorers MVP, benchmarks MVP-2 |
| `/automations` | Automations and connectors | `g a` | MVP |
| `/factory` | Factory definition | `g f` | MVP |
| `/settings`, `/people` | Settings, roles, secrets, runners, models | menu | Later (basic in MVP) |

**Status strip (always visible).** Left: page name or breadcrumb. Middle: command bar trigger. Right: ambient state, in this order: running count with arc dot, waiting-on-you count in amber, spend today, local model capacity (example: "GB10 3 of 4 slots"), applied definition commit. Each item is a link to its detail. Nothing here blinks except the single arc dot.

**Command bar (Ctrl/Cmd+K, or `/`).** One input. It understands three kinds of intent:

1. **Go**: "traces", "T-211", "tdd-green".
2. **Do**: "retry T-211 from green on sonnet", "compare tdd-green v7 and v8", "run benchmark implement-green", "show traces that failed a scorer", "pause T-212".
3. **Start**: any other sentence becomes "Start a thread: ...". A ticket key (`CE-71`, `INC0048213`, `#482`) becomes "Start a thread from ticket ...".

Results are grouped: New work, Go to, Waiting on you, Threads, Actions. Up and Down move, Enter runs, Esc closes. In the product the intent parser is a small model call with a deterministic fallback (prefix match). Actions that change things show a one-line preview with cost before Enter confirms.

---

## 4. Screens

Each screen lists purpose, layout, contents, actions, states and keys. "States" always covers empty, loading and error.

Global state rules:

- **Loading**: skeleton rows in the final layout (no spinners on whole pages). Data older than 5 seconds shows "Updated 12 s ago" in grey.
- **Error**: an inline panel in place of the content: what failed, what it means, one action. Example: "Could not reach the runtime. Threads keep running. Retry."
- **Connection lost**: the arc dot in the status strip turns grey and the strip says "Reconnecting". Views stay readable. Actions queue for up to 30 seconds, then fail with a message.
- **No permission**: the control is shown disabled with a tooltip naming the role needed.

### 4.1 Inbox (home). MVP

**Purpose.** Show only what needs this person. Let them answer without leaving.

**Layout.** Heading with a count ("4 things need you"). Two columns. Left, wide: "Waiting on you" list. Right, narrow: "In flight" and "Since you were last here".

**Contents.**

- *Waiting on you* items, sorted by age and risk. Four kinds, each with a left edge color:
  - Gate (amber): a question from a thread.
  - PR review (amber): a PR is open.
  - Stopped thread (red): a failure or cap needs a decision.
  - Factory change (grey): a definition PR needs review.
- Each item shows: origin badge, thread id, thread title, age, the question as a heading, one or two sentences of context, Stand-in confidence, risk.
- Quick actions on the item: "Accept [Stand-in answer]" (one click), "Answer" (opens the gate drawer), "Open thread".
- *In flight*: running and queued threads with stage rail, stage and worker.
- *Since you were last here*: a short digest in sentences, newest first, with links.

**Actions.** Accept, Answer, Decide, Review, Open thread, Snooze (later), Hand to another person (later).

**States.** Empty: "Nothing needs you. All threads are moving or finished." with a link to the blueprint. Loading: 3 skeleton items. Error: inline panel.

**Keys.** `j` `k` move. `Enter` opens the gate drawer. `y` accepts the Stand-in answer (product; prototype uses the button). `o` opens the thread.

### 4.2 Threads. MVP (list), Later (board, saved views)

**Purpose.** Find and scan all work.

**Layout.** Title, view switch (List, Board), "New thread" button, filter chips, then the table or board.

**List columns.** Origin, id, title with repo and ticket, position (stage rail), state with stage, confidence, risk, diff, cost against budget (with meter, amber over 85%), updated.

**Board.** Columns by stage group: Shaping, Building, Reviewing, Pull request. Cards show the rail, state and confidence. The board is read-only: stages change by blueprint rules, not by dragging.

**Filters.** All, Mine, Waiting on me, Running, Finished. Later: repo, origin, flow, risk, model, owner, saved views, text search.

**Actions.** Open, New thread, multi-select then Pause or Stop (later).

**States.** Empty factory: "No threads yet. Describe a change in the command bar, or connect Jira." Empty filter: "No threads match this filter." Loading: skeleton rows.

**Keys.** `j` `k` move, `Enter` open, `n` new thread, `v` switch view (later).

### 4.3 Thread detail. MVP

**Purpose.** Understand one change and steer it.

**Layout.** Two columns. Main column: header, trust signals, large stage rail, tabs. Side column (360 px): live agent panel with steer box when running, or the decision card when waiting or stopped.

**Header.** Origin and ticket link, repo, branch name, state. Title. Trust signals row: confidence with 5-tick meter and percent, risk, diff (+ and - and file count), cost of budget.

**Stage rail (large).** One labelled segment per stage of this thread's flow. Under each: "done", the current sub-stage, or the worker that will run it. Click a segment to filter the story to that stage and to show that stage on the blueprint.

**Tabs.**

1. **Story** (default). Timeline grouped by stage. Each event has a time, a headline sentence, a "why" sentence, and chips that link to artifacts, the diff, the gate answer, or the exact trace span. Kinds of events: stage finished, gate asked and answered (with who, including Stand-in), failure and recovery, steer message, retry, hook denial, budget warning, PR opened. The last row is always "Next: ..." with an estimate. Repeated tool noise is never shown here.
2. **Artifacts.** Table: name, summary, stage, time. Types: plan and spec files, decisions log, test results, screenshots, review findings (as a table with rule id, file and line, severity), Stand-in log, pull request, external links. Each artifact has versions and opens in a drawer. Runtime-captured artifacts carry a "captured by runtime" mark.
3. **Diff.** Unified or split diff of the worktree against the base branch. Scope chips: all changes, since last stage, one phase, one file. Later: comment on a line to send a steer note with file and line attached.
4. **Runs and cost.** Table of runs: stage, worker, model, try, time, tokens, cost, score, link to trace. Footer: total against budget and the pins (definition commit, skill versions).

Later tabs: Preview (app port from the sandbox), Terminal (read-only), Files.

**Side panel when running.** Header: worker, model, harness, sandbox name. Live activity stream: one line per tool call or plan note, newest at the bottom, auto-scroll that stops when the user scrolls up. Steer box with a mode switch:

- **Steer**: the message is delivered at the next tool boundary and changes the work.
- **Ask aside**: a read-only question answered from the thread record. The agent is not interrupted.

Buttons: Send, Pause, Retry from a stage.

**Side panel when waiting or stopped.** The gate or failure card: tag, question, context quote, "Answer" or "Decide" button, where it was asked, and a note that waiting costs nothing (sandbox asleep, worktree kept).

**Side panel when closed.** Summary and "Turn this thread into a benchmark task".

**Retry from a stage (drawer).** Lists stages up to the current one. Choosing one starts a new run from that stage. Earlier outputs are reused. Work after that point stays on the branch as a fork point. Model can be changed for the retry. Cost estimate shown.

**States.** Not found: "Thread T-999 was not found. It may have been archived." Loading: header skeleton, rail skeleton. Sandbox lost: side panel says "The sandbox stopped. The worktree is safe. Resume."

**Keys.** `1` to `4` tabs. `.` focus steer. `Ctrl+Enter` send. `a` answer gate. `p` pause (later). `r` retry from stage (later). `t` open trace of current run (later).

### 4.4 Gate answer flow. MVP

**Purpose.** Answer a question well in under a minute, on any device.

**Layout.** A drawer from the right on desktop, a bottom sheet on a phone. Top to bottom: thread reference; gate tag (gate name and stage); question; trust signals; "What you need to know" (context, with chips to the spec, diff and trace); Stand-in suggestion with reason and confidence; answer choices; optional note; footer with "Send answer".

**Rules.**

- Choices come from the gate's `outputs` vocabulary. Each choice has a label and one line that says what happens next.
- The Stand-in suggestion is preselected when present.
- "Something else" or "Ask for a change" requires a note.
- A free-text reply that is a question does not close the gate. The foreman answers it and the gate stays open. The UI says so.
- The answer records who, when, the raw text, the classified value, and the artifact revision it refers to. All of this shows in the story.
- The same answer can come from Slack, Teams, the ticket, or the phone view. The first valid answer wins. Later answers are shown as "already answered by Mara at 09:41".
- Stopped-thread decisions use the same drawer with choices such as: retry from a stage with a note, retry on another model, finish as a draft PR, stop.

**States.** Already answered: read-only summary. Offline: "Your answer is saved and will send when you are back online." Stale: if the artifact changed since the gate opened, a banner says "The spec changed 3 minutes ago. Review revision 3."

**Keys.** `1` to `4` choose. `Ctrl+Enter` send. `Esc` close.

### 4.5 Trace explorer. MVP

**Purpose.** See exactly what a run did, find where it went wrong, and turn that into a fix.

**Layout.** Three panes. Left (270 px): trace list with filter chips. Center: span waterfall for the selected trace. Right (340 px): span detail.

**Trace list.** One row per run: thread, stage and try, main skill version, duration, score (red under the pass mark), cost, "live" tag. Filters: All, Failed a scorer, Has errors, Uses [skill version], Live. Later: full query (model, worker, stage, tool, cost over X, date) and saved filters.

**Waterfall.** Rows are spans, indented by parent. Bar color by kind: model call (arc), tool call (green), error (red), human wait or hook decision (amber), agent or workflow (grey). Duration on the right. Span names follow the OTel GenAI convention: `invoke_workflow`, `invoke_agent <worker>`, `chat <model>`, `execute_tool <tool>`, plus `blackarc.gate`, `blackarc.hook`, `blackarc.check`, `blackarc.score`. Live traces grow in place.

**Span detail.** Kind tag, name, one-sentence summary of what and why (the decision), then attributes: start, duration, tokens (input, output, cache), cost, worker, model, harness version, skill and version, stage prompt and digest, definition commit. For model calls: input and output messages (collapsed, stored by reference). For tools: arguments and output, exit code. For hooks: the rule and the decision. Actions: Copy link, Open the skill, Score this span, Add to benchmark.

**Compare runs.** A toggle swaps the waterfall for a two-column compare of two runs of the same stage: result, model, skill, input changes, tool calls, errors, tokens, cost, first wrong turn. Differences are colored. Later: aligned span diff.

**States.** No traces: "No runs yet. Traces appear as soon as a thread starts." Content expired: "The message content was removed after 90 days. Timing and cost remain." Loading: skeleton bars.

**Keys.** `j` `k` step spans. `c` compare. `e` jump to next error (later). `b` add to benchmark (later).

### 4.6 Blueprint map. MVP (live), MVP-2 (edit)

**Purpose.** See the workflow as a place, see where every thread is, and find pile-ups.

**Layout.** Canvas on a drafting grid with an inspector on the right (340 px). Toolbar: blueprint name, definition status, legend, Live or Edit switch.

**Canvas.** Stages are nodes with name and worker. A small amber diamond marks a stage with a human gate. Nested scopes are dashed frames with a label naming the driver. Edges are arrows. Conditional edges show their `when` text on hover and in the inspector. Loop edges curve below. Each thread in flight is a token beside its current stage, colored by state, labelled with its id. Running tokens pulse slowly. When a thread moves, its token travels along the edge (180 ms) so the eye can follow.

**Inspector, stage selected.** Description, worker and whether it runs inline or as a child, prompt file link, gates and their policy, median time and cost, 30-day score, exits, threads here now, and a pile-up note when a stage has unusual revisits or waits.

**Inspector, edge selected.** The condition, how often it was taken, how often the edge judge agreed with the driver, how often it went to a person.

**Edit mode.** Fields become editable: worker, prompt, gates, conditions. Add stage, add edge, add gate. A banner says: "Editing on branch edit/blueprint. Threads in flight keep a41c9e2." Validation runs on each change and marks bad nodes in red with the rule id. "Open change as a PR" creates the definition PR and moves to the Factory screen. Imported (extended) blueprints are read-only with an "Eject" action (later).

**States.** No blueprint: "This factory has no blueprint. The foreman handles each request as one conversation. Add a blueprint." Invalid definition: the map shows the last valid version with a red banner. Large graphs: zoom, pan and a mini-map (later).

**Keys.** Arrow keys move between nodes (later). `Enter` opens the selected thread. `e` toggles edit.

### 4.7 Skills and tools registry. MVP (skills), MVP-2 (tools, promote)

**Purpose.** Know what every worker uses, how each version performs, and change it safely.

**Layout.** List on the left with Skills and Tools tabs. Detail on the right.

**List row.** Name, production version, candidate tag if any, main user, 30-day score.

**Detail.** Title and description. Facts: production version, used by (workers), stages, runs in 30 days, score, source file. **Versions table**: A and B radio columns, version with label (production, candidate) and content digest, changed, by, evidence (runs or benchmark trials), score, score bar. **Diff**: side by side of A against B, with the score change in the header and a link to failing traces on A. Actions: Benchmark B against A, Promote B, Roll back (later).

**Rules.**

- A version is created when skill content changes in the factory repo. Versions are content-hashed and never edited.
- Labels (`production`, `candidate`) are pointers. Promote moves the label through a definition PR.
- Each run is pinned to the versions it started with. This is shown on runs and spans.
- Tools show the same: version, schema digest, error rate, used by, guarded by which hooks.

**States.** One version only: "One version is in use. Edit it in the factory repo and the new version appears here." Empty: "No skills found. Add a folder under skills/."

**Keys.** `j` `k` move in the list. `d` focus diff (later).

### 4.8 Evaluate: benchmarks and scorers. Scorers MVP, Benchmarks MVP-2

**Benchmarks purpose.** Decide with data: which model, harness, skill version or blueprint branch to use.

**Benchmark layout.** Suite header (target, task count, repetitions). **Recommendation banner**: one sentence naming the winner and why, with a "Promote" button. **Setups table**: setup, model, harness, skill, quality, tasks passed, cost per task, median time, with tags (Current production, Best value, Highest quality). **Quality against cost** scatter chart. **Task grid**: one cell per task per setup (pass, partial, fail). Each cell opens the trial trace. A note calls out tasks that fail everywhere.

**Benchmark actions.** Run again, Add a setup (model, harness, skill version, runner, or a candidate branch of the definition), Add tasks from a thread or trace, Promote the winner (opens a definition PR with the benchmark attached as evidence), Rescore.

**Run dialog (later detail).** Choose setups, repetitions, extra scorers, budget cap. Shows estimated cost and time. Local model slots used are shown so a benchmark does not starve live threads.

**Scorers purpose.** Watch quality over time and find what to fix.

**Scorers layout.** Table: scorer, what it judges, 30-day pass rate, 7-day bars, sample rate, pass mark. Selecting a row shows the rubric with labels and scores, and the list of runs that failed it, with a pattern line ("18 of 23 failures used tdd-green v7") that links to the registry compare.

**States.** No scorers: "No scorers yet. Add one to start measuring quality." Benchmark running: cells fill in live, banner says "36 trials, 14 done". Not enough data: "A recommendation needs 2 comparable setups."

**Keys.** `Tab` between tabs. Grid cells are buttons and reachable by keyboard.

### 4.9 Automations and connectors. MVP

**Purpose.** Control how work enters the factory.

**Layout.** Title, "Add a connector", three tabs.

- **Automations.** One row each: on/off switch, source badge, name, trigger as a sentence ("When a Jira issue gets the label factory"), target (Foreman from start, a stage, or a script), last fired, count in 7 days. Opening a row shows the trigger, filter, run prompt and recent events (later: a builder with a test event).
- **Connectors.** Cards: name, status (Connected, token expiring, Not connected), scope. Clicking opens the setup drawer with four steps: Authorize, Choose scope, Send a test event, Create an automation.
- **Event log.** Time, source, event, what happened (Started T-212, Ignored with the reason, Duplicate dropped, Rejected with the reason). This is the first place to look when "my ticket did not start".

**Rules.** Switching an automation off creates a one-line definition change. Secrets are named, never shown. One ticket never starts two threads: a second event continues the existing thread.

**States.** No connectors: "Connect the tool where your team asks for work." Connector unhealthy: amber card with the fix. Webhook rejected: shown in the log with "bad signature".

### 4.10 Factory definition. MVP

**Purpose.** Manage, validate and test the factory itself.

**Layout.** Left: branch selector and file tree with error and changed marks. Right: heading, actions (Validate, Dry run on a past thread, Approve PR), Validation panel, then two panes: file view and either "Changes in this PR" (diff) or "Effective values" (after defaults, imports and extends).

**Validation panel.** Errors and warnings with rule id (for example V-41), plain message, file and line link, and a one-click fix when the fix is safe. Header shows counts, spec version and rules checked. Errors block Approve.

**File view.** Line numbers. Error lines are marked red, warning lines amber. Later: in-place edit with schema hints and completion.

**Dry run.** Replays a finished thread, or a benchmark task, against the branch in a sandbox. Shows the path taken on the blueprint and any difference from the original.

**Rules.** The applied commit is shown everywhere. Merging is done by a person on the git host or by "Approve and merge" for Builders and Admins. New threads use the new definition. Threads in flight keep theirs. Tuning-loop PRs carry linked evidence (failing traces, benchmark).

**States.** Repo unreachable: last synced copy with a banner. Invalid main: red banner on every screen, "New threads are blocked until the definition is valid. In-flight threads continue."

---

## 5. Key user flows

### 5.1 New idea to pull request

1. Press `Ctrl+K`. Type "add csv export to reports". Press `Enter` on "Start a thread".
2. A thread is created at intake. The story says the foreman is reading the request. The user can leave.
3. The foreman picks the repo and the flow (full, lean, bug). If unclear, a gate asks. The Stand-in answers routine gates.
4. The spec is written. A gate "Approve the spec?" lands in the inbox and in linked channels.
5. The user approves (inbox, phone or Slack). Implement starts: tests first, then code, runtime checks.
6. Review lenses run. Blocking findings send it back to implement, at most 2 times.
7. The PR opens. Inbox item: "Review pull request". Flagged Stand-in decisions are at the top of the PR.
8. A person reviews and merges on the git host. The factory never merges. The thread closes and the worktree is removed.

### 5.2 A Jira ticket arrives through an automation

1. Someone adds the label "factory" to CE-71.
2. Event log: `issue_labeled` matched `jira-factory`, started T-212. A comment with the thread link is posted on the card.
3. The thread shows origin Jira CE-71. Progress and questions mirror to the card.
4. Gates can be answered by a comment on the card. The answer shows in the story with the person's name.
5. When the PR opens, the card gets the link. When it merges, the card can be moved by rule.

### 5.3 Answering a gate

1. Amber count rises by one. On a phone, a push or Slack message arrives with the question and buttons.
2. Open the inbox. `j` to the item. Either click "Accept [suggestion]" or press `Enter`.
3. In the drawer, read "What you need to know". Open the spec or diff if needed.
4. Press `1`, `2` or `3`. Add a note if asked. `Ctrl+Enter`.
5. Toast: "Answer sent. T-209 is running again." The item leaves the inbox. The story records the answer.

### 5.4 A run fails: steer or retry from a stage

1. T-211 turns red. Inbox: "Verify failed 3 times. Choose what happens next."
2. Open the decision. The context says what the trace shows and that the visit cap was reached.
3. Options: retry from green with a note, retry on another model, finish as a draft PR, stop.
4. To look first: open the thread, Runs tab, click Trace on the failing run, `e` to the error span.
5. Choose "Retry from green with a note", write "use Decimal literals in the 4 discount tables", send.
6. A new run and trace start from green. Earlier outputs are reused. The story shows the retry and the note.
7. For a running thread, use the steer box instead: the note applies at the next tool call without a restart.

### 5.5 Tuning: failing traces to a promoted skill version

1. Evaluate, Scorers. Procedure Compliance is at 77%. Select it.
2. "Runs that failed this scorer" shows the pattern: 18 of 23 used tdd-green v7.
3. Open a failing trace. Step to the first wrong turn. Read the span: the skill text allowed it.
4. "Add to benchmark" on two failing traces. They become pinned tasks (title, prompt, success criteria, starting commit) for review.
5. Open the skill. Edit it (in the repo or through the tuning loop). A candidate version v8 appears.
6. In the registry, select A = v7, B = v8. Read the diff.
7. "Benchmark v8 against v7". Add setups if wanted. Run.
8. Results: recommendation, table, scatter, task grid. B wins on value.
9. "Promote B" opens a definition PR with the benchmark and traces attached.
10. Factory screen: validation runs. Fix any error. A Builder approves. New threads use v8. The registry shows v8 as production and tracks its live score next to the benchmark score.

### 5.6 Editing a blueprint

1. Blueprint, switch to Edit.
2. Select a stage or edge. Change the worker, a gate, or a condition. Add a stage or an edge.
3. Validation marks problems in place (unknown target, `end` not reachable, two foremen).
4. "Open change as a PR". The Factory screen shows the diff and validation.
5. Optional: "Dry run on a past thread" to see the new path.
6. Approve. New threads use it. The map shows in-flight threads on their original version with a small "older definition" mark.

### 5.7 Adding a connector

1. Automations, "Add a connector". Pick ServiceNow.
2. Authorize: sign in or paste a token. It is stored by name.
3. Choose scope: instance and assignment groups.
4. Send a test event: the drawer waits and then shows how the event maps to a thread (title, body, requester, link).
5. Create an automation: pick the trigger and filter. A definition PR adds `automations/servicenow-incidents/automation.md` and, if needed, a webhook file.
6. The event log shows the first real event.

### 5.8 Running a benchmark

1. `Ctrl+K`, "run benchmark implement-green". Or Evaluate, Benchmarks, "Run again".
2. Dialog: choose setups, repetitions, budget cap. See estimated cost, time and local slots used.
3. Start. Cells fill in live. Each cell links to its trial trace.
4. When done, the recommendation appears. Promote, or add a setup and run again.

---

## 6. Real-time behavior

Transport: one WebSocket (or SSE) per session, with events keyed by thread and run. The UI is optimistic for the user's own actions and reconciles on the server event.

| What | Updates live | How it shows |
|---|---|---|
| Thread state and position | Yes | Rail segment changes color. Token moves on the map. |
| Live agent activity | Yes, per tool call and plan note | New line in the side panel. Batched at most 4 lines per second. |
| Model output tokens | Yes, in the trace span only | Not streamed into the story |
| Story events | Yes, when a meaningful event happens | New row slides in at the bottom. No scroll jump. |
| Cost and tokens | Every 2 seconds while running | Numbers change in place, no animation |
| Inbox items | Yes | New item appears at the top. The amber count changes. One soft highlight for 2 seconds. |
| Trace waterfall of a live run | Yes | Bars grow. New spans append. |
| Benchmark trials | Yes | Cells fill in |
| Validation | On save or push | Panel refreshes |
| Runner and model capacity | Every 10 seconds | Status strip |

Rules:

- No toast for progress. Toasts confirm only the user's own actions.
- Never steal focus or scroll position. If new content arrives above, show "3 new" as a small pill.
- If the user is typing an answer, an incoming answer from someone else shows as a banner, not a replacement.
- Presence (later): small initials on a thread when another person is viewing or answering.

---

## 7. Roles and permissions as seen in the UI

| Role | Can | Sees differently |
|---|---|---|
| Viewer | Read everything except secrets | No action buttons. Steer box hidden. |
| Responder | Viewer, plus answer gates assigned to them or their group | Inbox works. Steer hidden. |
| Operator | Responder, plus start threads, steer, pause, retry, stop, run benchmarks | Full thread controls |
| Builder | Operator, plus edit the definition, registry, scorers, automations, approve definition PRs | Edit modes on |
| Admin | Builder, plus connectors, secrets, runners, models, people, budgets | Settings visible |

UI rules:

- Controls the user cannot use are shown disabled with the reason, unless they would reveal something sensitive.
- Every human action is signed in the story: "Mara approved the spec at 09:41 from Slack".
- Gates can be routed to a person or a group. The inbox shows "Waiting on you" and, under a second filter, "Waiting on my team".
- An audit log (Admin, later) lists every action with actor, time and source.
- Secrets are shown by name only. Values are never rendered.
- Sign-in through OIDC or SAML. Identity from Slack, Jira and others is mapped to the same person so answers from any channel are attributed.

---

## 8. Accessibility

Target: WCAG 2.2 AA.

- **Contrast.** Body text at least 7:1 on the base surface in both themes. Muted text at least 4.5:1. Accent colors used as text meet 4.5:1 (the light theme uses darker arc and amber values for this reason). The prototype's `faint` color is below 4.5:1 in the dark theme. Use it only for hints that repeat other information, or lighten it to `#70808f` in the build.
- **Color is never the only signal.** Every state has a word. Diff lines have + and - marks. Benchmark cells have labels. Rail segments have titles and an aria-label ("Stage 6 of 8: implement").
- **Keyboard.** Every control is reachable in a logical order. Focus is always visible (2 px arc outline). Drawers and the command bar trap focus and return it on close. Single-letter shortcuts are off while typing and can be turned off in settings.
- **Screen readers.** Landmarks for nav, main and complementary panels. Tabs, radio groups, switches and dialogs use the correct roles. The toast region is `aria-live="polite"`. The live agent stream is `aria-live="off"` with a "Read latest" button, so it does not flood the reader. The blueprint has a list view alternative (stages, exits, threads) for non-visual use.
- **Motion.** Only two motions happen without user action: the slow pulse on running items and the token moving on the map. Both stop under `prefers-reduced-motion`.
- **Targets.** Minimum 24 px on desktop, 44 px on touch.
- **Text.** Sentence case. No all-caps labels. Layout holds at 200% zoom.

---

## 9. Responsive and mobile

Breakpoints: wide (over 1100 px), medium (760 to 1100 px), phone (under 760 px).

- **Medium.** Side panels move below the main column. The trace detail moves below the waterfall.
- **Phone.** The nav rail becomes a bottom bar. The status strip keeps the page name and the command bar. Tables hide diff and cost columns. Drawers become bottom sheets at 92% height.

**The phone job is answering gates.** The phone view must make these excellent:

1. A push or chat message deep-links to the gate sheet.
2. The sheet shows the question, trust signals, context, the Stand-in suggestion and large choice buttons (at least 48 px high).
3. "Read the spec" opens a readable, single-column artifact view. The diff uses unified mode with horizontal scroll per file.
4. Send. A confirmation shows. The user can close the tab.
5. The inbox list is fully usable with one thumb. "Accept [suggestion]" is one tap.

Not in scope on a phone: blueprint editing, definition editing, benchmark setup. These screens are readable but say "Open on a larger screen to edit".

---

## 10. Design tokens

### 10.1 Color

| Token | Dark | Light | Use |
|---|---|---|---|
| `bg` | `#0d1218` | `#eef1f4` | App background |
| `surface` | `#131a22` | `#fbfcfd` | Panels |
| `raised` | `#1a232d` | `#ffffff` | Hover, selected rows, controls |
| `sunk` | `#0a0e13` | `#e4e8ec` | Nav rail |
| `line` | `#232e3a` | `#d5dbe2` | Hairlines |
| `line-strong` | `#34424f` | `#b4bec9` | Control borders, idle rail segments |
| `text` | `#dde5ed` | `#15202b` | Body |
| `muted` | `#8a9aab` | `#566574` | Secondary text |
| `faint` | `#5b6a7a` | `#8593a1` | Tertiary text, column heads |
| `arc` | `#7fd4ff` | `#0a63ad` | Live, selected, primary action, links |
| `signal` | `#ffb454` | `#a85a00` | A person is needed, warnings |
| `ok` | `#5fd3a2` | `#137a52` | Passed, merged, additions |
| `bad` | `#f4776f` | `#c0362d` | Failed, stopped, deletions |

Each accent has a wash (about 10% alpha) for backgrounds. Rule: at most one arc element and one amber element should compete for attention in any panel.

### 10.2 Type

| Role | Family | Size / line | Weight |
|---|---|---|---|
| Headings, page titles, panel titles | Archivo Narrow (fallback Avenir Next Condensed, Roboto Condensed, Arial Narrow) | 24/28 page, 17/22 section, 14/17 panel | 600 |
| UI and body | Archivo (fallback Avenir Next, Segoe UI Variable, Helvetica Neue) | 13/19 base, 12/17 small, 15/20 item heading | 400, 600 |
| Code, diffs, file content, live stream | Commit Mono (fallback JetBrains Mono, SF Mono, Cascadia Code) | 12/19 | 400 |

Numbers use tabular figures everywhere. Mono is used only for code, file content and digests, never for ordinary labels. Fonts are bundled with the app (self-hosted, no network fetch). The prototype uses the fallbacks if Archivo is not installed.

### 10.3 Space, radius, motion

| Token | Value |
|---|---|
| Space scale | 4, 8, 12, 16, 24, 32, 48 px |
| Row height | 36 to 52 px (two-line rows) |
| Radius | 3 px controls and tags, 6 px panels, 10 px sheets and command bar, full round for state dots and filter chips only |
| Borders | 1 px hairlines. No drop shadows except overlays. |
| Motion | 90 ms for hover and toggles, 180 ms for drawers and token moves, ease `cubic-bezier(.2,.7,.2,1)`. Running pulse 2.2 s. |
| Focus | 2 px `arc` outline, 2 px offset |
| Elevation | Overlays only: `0 18px 50px` shadow and a 55% scrim |

---

## 11. Core components

| Component | Notes |
|---|---|
| Stage rail (small, large) | Segments from the thread's flow. States: done, now (running, gate, failed, done, queued), todo. Large variant has labels and is clickable. |
| State label | Dot plus word. Never the dot alone. |
| Origin badge | Two letters in a square: Ji, SN, Li, GH, GL, Sl, Id, Cr. Tooltip has the full name and reference. |
| Trust signals | Confidence meter (5 ticks plus percent), risk word, diff counts, cost of budget with meter. |
| Need item | Inbox row with edge color, question, context, quick actions. |
| Gate drawer | See 4.4. Also used for stop decisions. |
| Story event | Time, pin, headline, why, link chips. |
| Live stream | Mono lines, tool name column, auto-scroll with pause on scroll. |
| Steer box | Mode switch, textarea, Send, Pause, Retry. |
| Span row and waterfall | Indented name, lane with bar, duration. |
| Key-value list | For attributes and facts. |
| Diff view | Unified and split. File headers. + and - marks. |
| Version table | A and B radios, labels, digest, evidence, score bar. |
| Blueprint node, edge, scope frame, thread token | SVG. Gate diamond marker. |
| Scatter chart, task grid, mini bars, meter | Small charts with text alternatives. |
| Table, row list, board card | Dense. Hover and current-row styles. |
| Tabs, segmented switch, filter chip, tag, button (primary, default, ghost, warn), switch | Standard controls. |
| Command bar | Grouped results, hints, footer keys. |
| Drawer and bottom sheet | Focus trap, Esc to close. |
| Toast | Own-action confirmation only. 3 seconds. |
| Empty, loading skeleton, inline error | One sentence of what, one action. |
| Validation row | Rule id, message, file and line, quick fix. |
| File tree and code view | Line numbers, error and warning marks. |
| Connector card and setup steps | Status dot plus word. |

---

## 12. Keyboard shortcuts

| Key | Action | Where |
|---|---|---|
| `Ctrl/Cmd+K`, `/` | Command bar | Everywhere |
| `n` | New thread | Everywhere |
| `g` then `i t b r s e a f` | Go to Inbox, Threads, Blueprint, Traces, Skills, Evaluate, Automations, Factory | Everywhere |
| `j` / `k` | Next / previous item or span | Lists, trace |
| `Enter` | Open selected | Lists |
| `a` | Answer the open gate | Thread |
| `1` to `4` | Choose an answer / switch tab | Gate drawer / thread |
| `Ctrl/Cmd+Enter` | Send answer or steer message | Gate, steer box |
| `.` | Focus the steer box | Thread |
| `c` | Compare runs | Traces |
| `\` | Switch theme | Everywhere |
| `?` | Shortcut list | Everywhere |
| `Esc` | Close panel, leave field | Everywhere |
| Later: `y` accept suggestion, `o` open thread, `p` pause, `r` retry, `e` next error, `b` add to benchmark, `v` switch view | | |

---

## 13. MVP scope

| Area | MVP | MVP-2 | Later |
|---|---|---|---|
| Inbox | Gates, PR reviews, stops, quick accept | Team inbox, snooze | Hand-off, digests by email |
| Threads | List, filters, new thread | Board, search | Saved views, bulk actions, fork compare |
| Thread detail | Story, artifacts, diff, runs, live panel, steer, pause, retry from stage | Ask aside, line comments | Preview, terminal, files, fork at event |
| Gate flow | Drawer, phone sheet, Stand-in suggestion, Slack answers | Teams, ticket comments, routing to groups | Timeouts with fallback |
| Traces | List, waterfall, span detail, basic filters | Compare runs, add to benchmark, score a span | Query language, aligned diff, export |
| Blueprint | Live map, inspector | Edit mode, dry run | Mini-map, imported scopes, eject |
| Registry | Skills, versions, diff, pins | Tools, promote, score impact per version | MCP servers, rollback, import from other repos |
| Evaluate | Scorers table, rubric, failing runs | Benchmarks, recommendation, promote | Metrics tabs (spend, efficiency, autonomy), self-improvement PR list |
| Automations | List, on/off, event log, Jira, GitHub, Slack, cron, webhook | ServiceNow, Linear, GitLab | Teams, Azure DevOps, visual trigger builder |
| Factory | Files, validation, diff, effective values | Quick fixes, in-place edit | Schema-aware editor |
| Platform | Dark and light themes, command bar (go and start), roles (Viewer, Operator, Admin) | Command bar actions, Responder and Builder roles | Audit log, presence, SSO mapping UI |

---

## 14. Open points for the build team

1. `research/02-omp-harness.md` was not available. When it arrives, confirm: the exact event names `omp` emits in RPC mode (they feed the live stream and spans), how steer messages are injected at a tool boundary, how a session is resumed for "retry from a stage", and which hook events exist (they appear as `blackarc.hook` spans).
2. Confidence needs a definition. Proposal: a blend of scorer results so far, Stand-in flags, check results and revisit count, shown as a percent with a "why" tooltip.
3. Risk needs a definition. Proposal: rules on touched paths (auth, migrations, public API), diff size, new dependencies, and flagged decisions.
4. "First wrong turn" in run compare needs a post-run analyzer. It can ship after MVP.
5. Gate timeouts: OFS defines none. The UI assumes no timeout by default and shows the age.
6. Commit attribution: the owner's rule is no agent co-author lines. Make it a factory setting, shown under Settings, not prompt text.
