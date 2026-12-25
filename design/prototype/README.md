# BlackArc Software Factory: interactive prototype

One file: `index.html`. No build step, no server, no network. All data is mock data for a factory named "forge" with 8 threads.

## How to open it

- Double-click `index.html`, or run `xdg-open design/prototype/index.html` (Linux) or `open design/prototype/index.html` (macOS).
- Best in a desktop browser at 1280 px wide or more. It also works at phone width (try 390 px) to see the gate answer sheet.
- Nothing is saved, except the theme choice. Reload to reset the data.

## Keys

| Key | Action |
|---|---|
| `Ctrl/Cmd+K` or `/` | Command bar |
| `n` | New thread (opens the command bar) |
| `g` then `i t b r s e a f` | Inbox, Threads, Blueprint, Traces, Skills, Evaluate, Automations, Factory |
| `j` / `k`, `Enter` | Move in a list, open the item |
| `a` | Answer the gate on the open thread |
| `1` to `4` | Pick an answer in a gate, or a tab in a thread |
| `Ctrl/Cmd+Enter` | Send an answer or a steer message |
| `.` | Focus the steer box |
| `c` | Compare runs (Traces) |
| `\` | Switch dark and light theme |
| `?` | Shortcut list |
| `Esc` | Close |

## What each screen shows

| Screen | Route | What to try |
|---|---|---|
| **Inbox** | `#/inbox` | The home screen. 4 items wait on you: 2 gates, 1 PR review, 1 stopped thread, plus 1 factory change. Click "Accept ..." for a one-click answer, or "Answer" for the full gate flow. The count in the nav and status strip drops. |
| **Gate answer flow** | from Inbox or a thread | Drawer (bottom sheet on a phone). Question, trust signals, context, the Stand-in suggestion, choices (`1` to `4`), note, Send. T-211 shows the same flow for a failed run: retry with a note, retry on another model, draft PR, or stop. |
| **Threads** | `#/threads` | All 8 threads with stage rail, state, confidence, risk, diff and cost. Filter chips. Switch between List and Board. |
| **Thread detail** | `#/thread/T-212` | The richest thread. Story timeline (what, why, next), Artifacts (click one), Diff, Runs and cost. On the right: live agent activity that streams, and the steer box (type and Send). "Retry from a stage" opens the stage picker. Open T-209, T-215, T-211, T-207, T-216 and T-203 to see the waiting, stopped, queued and merged versions of the side panel. |
| **Traces** | `#/traces` | Run list with filters, span waterfall, span detail. The failing `execute_tool bash` span is selected first. Step with `j` and `k`. Press `c` to compare two runs. "Add to benchmark" turns a trace into a task. |
| **Blueprint** | `#/blueprint` | The workflow graph with live thread tokens at their stages. Click a stage or an arrow to inspect it. Amber diamonds mark human gates. Switch to Edit, then "Open change as a PR". Click a token to open its thread. |
| **Skills and tools** | `#/registry/tdd-green` | Registry list with Skills and Tools tabs. `tdd-green` has 4 versions: pick A and B to change the side-by-side diff. "Promote v8" leads to the factory PR. Other entries show the single-version state. |
| **Evaluate** | `#/eval/bench`, `#/eval/scorers` | Benchmarks: recommendation, 4 setups (local and cloud model, two harnesses, two skill versions), quality against cost chart, task grid. Scorers: pass rates, rubric, failing runs and the pattern that points to a skill version. |
| **Automations and connectors** | `#/automations` | Automations with on/off switches and trigger sentences. Connectors tab: click a card for the 4-step setup drawer. Event log: what each incoming event did. |
| **Factory definition** | `#/factory` | Branch selector, file tree, validation panel with 1 error and 2 warnings, file view with marked lines, and the PR diff. Click "Remove the stages line" to fix the error. Switch the branch to `main` to see effective values. |
| **Command bar** | `Ctrl+K` | Type "trace" or "T-211" to go. Type "compare" or "retry" for actions. Type any sentence (for example "add csv export to reports") and press Enter to start a new thread. Type a ticket key such as `CE-90` to start from a ticket. |

## The tuning story, click by click

1. `#/eval/scorers`: select Procedure Compliance. Note "18 of 23 failures used tdd-green v7".
2. Open a failing run. In Traces, step to the red span.
3. "Open the skill". Compare v7 and v8 in the diff.
4. "Benchmark v8 against v7" shows the benchmark. Read the recommendation.
5. "Promote B" opens the Factory screen on PR #57. Fix the validation error. Approve.

## Limits of the prototype

- Spans, artifacts and diffs are the same sample for every thread.
- "Opens the real system" toasts stand in for links to Jira, GitHub and the repo.
- Blueprint edit mode shows editable fields but does not change the graph.
- Live updates are simulated by a timer on T-212.

See `../UX-SPEC.md` for the full behavior of every screen, the flows, roles, accessibility, mobile rules and design tokens.
