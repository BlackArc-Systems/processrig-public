import React, { useEffect, useState } from "react";
import { ArrowUpRight, BarChart3, CircleAlert, ClipboardCheck, FileCode2, Play, Timer } from "lucide-react";
import { request } from "./client";
import "./operations-pages.css";

const evaluationPath = "/evaluations";
const progressStatuses = new Set(["queued", "running", "waiting", "judging"]);
const sourceLink = path => "#/factory?view=source&file=" + encodeURIComponent(path);
const threadLink = id => "#/threads/" + encodeURIComponent(id);
const timestamp = time => time ? new Date(time).toLocaleString() : "—";
const percent = value => Number.isFinite(value) ? (Math.round(value * 1000) / 10) + "%" : "—";
const duration = value => Number.isFinite(value) ? (value / 1000).toFixed(value < 10_000 ? 1 : 0) + " s" : "—";
const statusLabel = status => status === "waiting" ? "Needs approval" : (status || "Unknown").replace(/^./, char => char.toUpperCase());

function Outcome({ row }) {
  const status = row.passed === true ? "passed" : row.passed === false ? "not passed" : row.status;
  const label = row.passed === true ? "Passed" : row.passed === false ? "Below threshold" : statusLabel(status);
  return <span className={`ops-status ops-${String(status || "").replace(" ", "-")}`}>{label}</span>;
}

function ScoreResults({ results, threads }) {
  if (!results.length) return <div className="ops-empty"><ClipboardCheck size={22}/><p>No score results yet.</p></div>;
  const byId = new Map(threads.map(thread => [thread.id, thread.title]));
  return <div className="ops-table-wrap">
    <table className="ops-table">
      <thead><tr><th>Thread</th><th>Target</th><th>Score</th><th>Outcome</th><th>Evaluated</th></tr></thead>
      <tbody>{results.map(row => <React.Fragment key={row.id}>
        <tr>
          <td><a href={threadLink(row.threadId)}>{byId.get(row.threadId) || row.threadId}<ArrowUpRight size={13}/></a></td>
          <td><code>{row.stageId || row.worker || "Full run"}</code></td>
          <td>{percent(row.score)}{row.label && <small>{row.label}</small>}</td>
          <td><Outcome row={row}/></td><td>{timestamp(row.createdAt)}</td>
        </tr>
        {row.rationale && <tr className="ops-table-note"><td colSpan={5}><details><summary>Evaluation rationale</summary><p>{row.rationale}</p></details></td></tr>}
        {row.error && <tr className="ops-table-note"><td colSpan={5}><p className="ops-warning">{row.error}</p></td></tr>}
      </React.Fragment>)}</tbody>
    </table>
  </div>;
}

function Scores({ scorers, results, threads, pending, act, modelReady }) {
  const [scorerId, setScorer] = useState("");
  const [threadId, setThread] = useState("");
  const active = scorers.find(scorer => scorer.id === scorerId) || scorers[0];
  const completed = threads.filter(thread => thread.status === "completed");
  const needsModel = active?.method === "judge" && !modelReady;

  if (!scorers.length) return <section className="panel ops-card"><h2>Scorers</h2><div className="ops-empty"><ClipboardCheck size={22}/>
    <div><strong>No scorers configured</strong><p>Add a rubric at <code>scorers/&lt;id&gt;/scorer.md</code>.</p></div>
    <a className="secondary" href={sourceLink("scorers/quality/scorer.md")}><FileCode2 size={15}/> Open source files</a>
  </div></section>;

  return <div className="ops-stack">
    <section className="panel ops-card">
      <div className="ops-heading"><div><h2>Scorers</h2><p>Evaluate a completed thread against a rubric.</p></div>
        <a className="secondary" href={sourceLink(`scorers/${active.id}/scorer.md`)}><FileCode2 size={15}/> Open rubric</a>
      </div>
      <form className="ops-form" onSubmit={event => { event.preventDefault(); act("/scores", { threadId, scorerId: active.id }); }}>
        <label>Scorer<select value={active.id} onChange={event => setScorer(event.target.value)}>
          {scorers.map(scorer => <option value={scorer.id} key={scorer.id}>{scorer.name || scorer.id}</option>)}
        </select></label>
        <label>Completed thread<select value={threadId} required onChange={event => setThread(event.target.value)}>
          <option value="">Select a thread</option>{completed.map(thread => <option value={thread.id} key={thread.id}>{thread.title}</option>)}
        </select></label>
        <button className="primary" type="submit" disabled={pending || !completed.length || !threadId || needsModel}><Play size={15}/>{pending ? "Scoring…" : "Score thread"}</button>
      </form>
      {!completed.length && <p>Complete a thread to score it.</p>}
      {needsModel && <p className="ops-warning">Configure a model provider to use this judge.</p>}
      <div className="ops-config">
        <div><strong>{active.name || active.id}</strong>{active.description && <p>{active.description}</p>}</div>
        <dl className="ops-facts">
          <dt>Method</dt><dd>{active.method || "Rubric"}</dd>
          <dt>Passing score</dt><dd>{percent(active.passingScore)}</dd>
          <dt>Sampling rate</dt><dd>{Number.isFinite(active.samplingRate) ? active.samplingRate + "%" : "—"}</dd>
          <dt>Scope</dt><dd>{[...(active.workers ?? []), ...(active.stages ?? [])].join(", ") || active.scopeMode || "Full run"}</dd>
        </dl>
        {!!active.labels?.length && <ul className="ops-chips">{active.labels.map(label => <li key={label.value} title={label.description}>{label.value} · {percent(label.score)}</li>)}</ul>}
      </div>
    </section>
    <section className="panel ops-card"><h2>Score results</h2><ScoreResults results={results.filter(result => result.scorerId === active.id)} threads={threads}/></section>
  </div>;
}

function BenchmarkComparison({ trials }) {
  const configs = new Map();
  for (const trial of trials) {
    const name = trial.configuration;
    const rows = configs.get(name) ?? [];
    rows.push(trial);
    configs.set(name, rows);
  }
  if (configs.size < 2) return null;

  return <div className="ops-table-wrap ops-comparison">
    <table className="ops-table">
      <thead><tr><th>Configuration</th><th>Measured trials</th><th>Mean score</th><th>Mean elapsed time</th></tr></thead>
      <tbody>{[...configs].map(([name, rows]) => {
        const scored = rows.filter(row => Number.isFinite(row.score));
        const timed = rows.filter(row => Number.isFinite(row.durationMs));
        const average = (items, key) => items.length ? items.reduce((sum, item) => sum + item[key], 0) / items.length : null;
        return <tr key={name}><td>{name}</td><td>{scored.length} of {rows.length} scored</td>
          <td>{percent(average(scored, "score"))}</td><td>{duration(average(timed, "durationMs"))}</td></tr>;
      })}</tbody>
    </table>
  </div>;
}

function TrialResults({ trials, tasks }) {
  const title = new Map(tasks.map(item => [item.id, item.title]));
  return <div className="ops-table-wrap"><table className="ops-table">
    <thead><tr><th>Task</th><th>Configuration</th><th>Score</th><th>Elapsed time</th><th>Tokens in / out</th><th>Trial</th></tr></thead>
    <tbody>{trials.map(trial => <React.Fragment key={trial.id}>
      <tr><td>{title.get(trial.taskId) || trial.taskId}{trial.commit && <small><code title={trial.commit}>Commit {trial.commit.slice(0, 12)}</code></small>}</td>
        <td><code>{trial.configuration}</code></td><td>{percent(trial.score)}</td>
        <td>{duration(trial.durationMs)}</td><td>{Number.isFinite(trial.inputTokens) ? trial.inputTokens.toLocaleString() : "—"} / {Number.isFinite(trial.outputTokens) ? trial.outputTokens.toLocaleString() : "—"}</td><td><Outcome row={trial}/>
          {trial.threadId && <small><a href={threadLink(trial.threadId)}>{trial.status === "waiting" ? "Review gate" : "Open trial thread"}<ArrowUpRight size={13}/></a></small>}
        </td></tr>
      {trial.rationale && <tr className="ops-table-note"><td colSpan={6}><details><summary>Trial rationale</summary><p>{trial.rationale}</p></details></td></tr>}
      {trial.error && <tr className="ops-table-note"><td colSpan={6}><p className="ops-warning">{trial.error}</p></td></tr>}
    </React.Fragment>)}</tbody>
  </table></div>;
}

function Benchmarks({ suites, runs, pending, act, modelReady }) {
  const [suiteId, setSuite] = useState("");
  const [runId, setRun] = useState("");
  const active = suites.find(suite => suite.id === suiteId) || suites[0];
  const selectedRuns = active ? runs.filter(run => run.suiteId === active.id) : [];
  const selectedRun = selectedRuns.find(run => run.id === runId) || selectedRuns[0];
  if (!active) return <section className="panel ops-card"><h2>Benchmarks</h2><div className="ops-empty"><BarChart3 size={22}/>
    <div><strong>No benchmark suites configured</strong><p>Add a suite at <code>benchmarks/&lt;id&gt;/suite.yaml</code>.</p></div>
    <a className="secondary" href={sourceLink("benchmarks/example/suite.yaml")}><FileCode2 size={15}/> Open source files</a>
  </div></section>;

  return <div className="ops-stack">
    <section className="panel ops-card">
      <div className="ops-heading"><div><h2>Benchmarks</h2><p>Compare configurations on repeatable tasks.</p></div>
        <a className="secondary" href={sourceLink(`benchmarks/${active.id}/suite.yaml`)}><FileCode2 size={15}/> Open suite</a>
      </div>
      <form className="ops-form ops-short-form" onSubmit={async event => {
        event.preventDefault();
        const run = await act("/benchmarks", { suiteId: active.id });
        if (run) setRun(run.id);
      }}>
        <label>Suite<select value={active.id} onChange={event => { setSuite(event.target.value); setRun(""); }}>
          {suites.map(suite => <option value={suite.id} key={suite.id}>{suite.name || suite.id}</option>)}
        </select></label>
        <button className="primary" disabled={pending || !modelReady || !active.tasks?.length} type="submit"><Play size={15}/>{pending ? "Starting…" : "Run benchmark"}</button>
      </form>
      {!modelReady && <p className="ops-warning">Configure a model provider to run benchmarks.</p>}
      {!active.tasks?.length && <p className="ops-warning">Add a task to this suite before starting a benchmark.</p>}
      <div className="ops-config">
        {active.description && <p>{active.description}</p>}
        <dl className="ops-facts"><dt>Tasks</dt><dd>{active.tasks?.length ?? 0}</dd>
          <dt>Configurations</dt><dd>{active.configurations?.length ?? 0}</dd>
          <dt>Target</dt><dd>{active.stage || active.worker || active.scopeMode || "Full workflow"}</dd></dl>
        {!!active.configurations?.length && <details className="ops-details"><summary>Configuration details</summary>
          <ul className="ops-chips">{active.configurations.map(config => <li key={config.name}><strong>{config.name}</strong>
            <small>{config.workers?.length ? config.workers.map(worker => worker.worker + ": " + (worker.model || worker.harness)).join(", ") : " Factory worker settings"}</small>
          </li>)}</ul>
        </details>}
      </div>
    </section>
    <section className="panel ops-card"><div className="ops-heading">
      <h2>Benchmark runs</h2>
      {selectedRun && <label className="ops-compact-field">Run <select value={selectedRun.id} onChange={event => setRun(event.target.value)}>
        {selectedRuns.map(run => <option value={run.id} key={run.id}>{timestamp(run.createdAt)} · {statusLabel(run.status)}</option>)}
      </select></label>}
    </div>
    {selectedRun ? <>
      <p className="ops-run-status"><Timer size={15}/> <Outcome row={selectedRun}/></p>
      <BenchmarkComparison trials={selectedRun.trials ?? []}/>
      <TrialResults trials={selectedRun.trials ?? []} tasks={active.tasks ?? []}/>
    </> : <div className="ops-empty"><Timer size={22}/><p>No runs for this benchmark yet.</p></div>}
    </section>
  </div>;
}

export default function Evaluation({ factory, view, threads }) {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [version, refresh] = useState(0);
  const query = "?factory=" + encodeURIComponent(factory.id);

  useEffect(() => {
    let stale = false;
    let timer;
    async function poll() {
      let interval = 10_000;
      try {
        const result = await request(evaluationPath + query);
        if (stale) return;
        setData(result);
        setLoadError("");
        if (result.results?.some(item => progressStatuses.has(item.status)) ||
          result.runs?.some(run => progressStatuses.has(run.status) || run.trials?.some(item => progressStatuses.has(item.status)))) interval = 2500;
      } catch (failure) {
        if (!stale) setLoadError(failure.message);
      } finally {
        if (!stale) timer = setTimeout(poll, interval);
      }
    }
    poll();
    return () => { stale = true; clearTimeout(timer); };
  }, [query, version]);

  async function act(operation, body) {
    setError("");
    setNotice("");
    setPending(true);
    try {
      const result = await request(evaluationPath + operation + query, body);
      setNotice(operation !== "/scores" ? "Benchmark started." : result.results?.every(row => row.status === "completed") ? "Score already available." : "Score queued.");
      refresh(value => value + 1);
      return result;
    } catch (failure) { setError(failure.message); }
    finally { setPending(false); }
  }

  return <>
    {loadError && <p className="error" role="alert"><CircleAlert size={15}/>{loadError}<button className="secondary" onClick={() => refresh(value => value + 1)}>Retry</button></p>}
    {error && <p className="error" role="alert"><CircleAlert size={15}/>{error}</p>}
    {notice && <p className="ops-notice" role="status">{notice}</p>}
    {data ? (view === "benchmarks"
      ? <Benchmarks suites={data.suites ?? []} runs={data.runs ?? []} pending={pending} act={act} modelReady={factory.mode === "model"}/>
      : <Scores scorers={data.scorers ?? []} results={data.results ?? []} threads={threads} pending={pending} act={act} modelReady={factory.mode === "model"}/>)
      : !loadError && <p role="status">Loading evaluation…</p>}
  </>;
}
