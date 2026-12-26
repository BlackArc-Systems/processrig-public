import React, { useEffect, useState } from "react";
import { ArrowUpRight, Cable, CircleAlert, Copy, FileCode2, GitBranch, Layers3, RefreshCw, Server, ShieldCheck, Waypoints, Workflow } from "lucide-react";
import { request } from "./client";
import "./operations-pages.css";

const sourceLink = path => "#/factory?view=source&file=" + encodeURIComponent(path);
const stageEditorLink = id => "#/factory?view=source&stage=" + encodeURIComponent(id);
const nameForWorker = (factory, id) => factory.workers.find(worker => worker.id === id)?.name || id;
const routes = to => Array.isArray(to) ? to : typeof to === "string" ? [{ stage: to }] : [];
const list = value => Array.isArray(value) ? value : value && typeof value === "object" ? Object.keys(value) : value ? [value] : [];
const display = value => typeof value === "string" ? value : JSON.stringify(value);
const names = value => list(value).map(item => typeof item === "string" ? item : item.name || item.id || display(item)).join(", ");
function networkPolicy(policy) {
  if (!policy) return "Default";
  if (typeof policy !== "object") return display(policy);
  const allowed = policy.allowedHosts === null ? "Allow unlisted hosts" : policy.allowedHosts?.length ? "Allow " + names(policy.allowedHosts) : "Deny outbound access";
  return policy.deniedHosts?.length ? allowed + "; deny " + names(policy.deniedHosts) : allowed;
}

function OpenFile({ path, children }) {
  return <a className="secondary" href={sourceLink(path)}><FileCode2 size={15}/>{children || "Open source"}</a>;
}

function Flag({ tone, children }) {
  return <span className={`ops-status ops-${tone}`}>{children}</span>;
}

function CopyAddress({ path }) {
  const [status, setStatus] = useState("");
  const value = new URL(path, window.location.origin).href;
  return <div className="ops-address">
    <input aria-label="Webhook endpoint" readOnly value={value} onFocus={event => event.target.select()}/>
    <button type="button" className="secondary" aria-label="Copy webhook endpoint" onClick={async () => {
      try { await navigator.clipboard.writeText(value); setStatus("Endpoint copied."); }
      catch { setStatus("Select and copy the endpoint field."); }
    }}><Copy size={16}/></button>
    {status && <small role="status">{status}</small>}
  </div>;
}

export function RunnerResources({ factory }) {
  const runners = factory.runners ?? [];
  return <section className="panel ops-card">
    <div className="ops-heading"><div><h2>Runners</h2><p>Execution environments defined by this factory.</p></div>
      {factory.editable && <OpenFile path="runners/local.yaml">Add runner source</OpenFile>}
    </div>
    {!runners.length && <div className="ops-empty"><Server size={22}/><div><strong>No named runners</strong>
      <p>{factory.runner ? `The instance uses its ${factory.runner} verification runner by default.` : "Configure a runner to run isolated verification."}</p></div></div>}
    <div className="ops-stack">{runners.map(runner => {
      const platform = [runner.platform?.os, runner.platform?.arch].filter(Boolean).join(" / ");
      const shape = runner.instanceShape ?? {};
      return <article key={runner.id} className="ops-resource">
        <div className="ops-heading"><div><h3>{runner.id}</h3>{runner.description && <p>{runner.description}</p>}</div>
          <Flag tone={runner.available ? "passed" : "waiting"}>{runner.available ? "Available" : "Unavailable"}</Flag>
        </div>
        {!runner.available && runner.unavailableReason && <p className="ops-warning">{runner.unavailableReason}</p>}
        <dl className="ops-facts">
          <dt>Platform</dt><dd>{platform || "—"}</dd>
          {runner.platform?.linux?.dockerImage && <><dt>Image</dt><dd><code>{runner.platform.linux.dockerImage}</code></dd></>}
          {shape.vcpus != null && <><dt>Compute</dt><dd>{shape.vcpus} vCPUs</dd></>}
          {shape.memoryGb != null && <><dt>Memory</dt><dd>{shape.memoryGb} GB</dd></>}
        </dl>
        {!!runner.setupCommands?.length && <details className="ops-details"><summary>Setup commands</summary><pre>{runner.setupCommands.join("\n")}</pre></details>}
        <OpenFile path={`runners/${runner.id}.yaml`}/>
      </article>;
    })}</div>
  </section>;
}

export function WebhookResources({ factory }) {
  const webhooks = factory.webhooks ?? [];
  return <section className="panel ops-card">
    <div className="ops-heading"><div><h2>Webhooks</h2><p>Authenticated event sources for factory automations.</p></div>
      {factory.editable && <OpenFile path="webhooks/intake.yaml">Add webhook source</OpenFile>}
    </div>
    {!webhooks.length && <div className="ops-empty"><Cable size={22}/><div><strong>No webhook sources</strong><p>Define an inbound webhook and connect it to an automation.</p></div></div>}
    <div className="ops-stack">{webhooks.map(webhook => {
      const unsupported = webhook.authMode === "signature" && !["github", "hmac-sha256"].includes(webhook.signatureScheme);
      return <article key={webhook.id} className="ops-resource">
      <div className="ops-heading"><div><h3>{webhook.id}</h3>{webhook.description && <p>{webhook.description}</p>}</div>
        <Flag tone={webhook.enabled && webhook.configured ? "passed" : "waiting"}>{!webhook.enabled ? "Disabled" : unsupported ? "Unsupported signature" : webhook.configured ? "Ready" : "Secret required"}</Flag>
      </div>
      {webhook.path && <CopyAddress path={webhook.path}/>}
      <dl className="ops-facts">
        <dt>Authentication</dt><dd>{webhook.authMode || "token"}</dd>
        {webhook.signatureScheme && <><dt>Signature scheme</dt><dd>{webhook.signatureScheme}</dd></>}
        <dt>Secret name</dt><dd><code>{webhook.secretName || "—"}</code></dd>
        {webhook.deliveryIdHeader && <><dt>Delivery ID header</dt><dd><code>{webhook.deliveryIdHeader}</code></dd></>}
      </dl>
      {!webhook.configured && webhook.enabled && <p className="ops-warning">{unsupported ? "The runtime supports GitHub and HMAC-SHA256 signing." : "Configure the named secret on the host to accept deliveries."}</p>}
      <OpenFile path={`webhooks/${webhook.id}.yaml`}/>
    </article>})}</div>
  </section>;
}

function StagesList({ factory, workflow, selected, onSelect }) {
  const stages = workflow.stages;
  const byId = new Map(stages.map(stage => [stage.id, stage]));
  return <ul className="ops-stages-list">{stages.map(stage => {
    const parent = byId.get(stage.parentId);
    return <li key={stage.id}><button type="button" onClick={() => onSelect(stage.id)} aria-pressed={stage.id === selected}>
      {stage.kind === "scope" ? <Layers3 size={16}/> : <Workflow size={16}/>}
      <span><strong>{stage.name || stage.id}</strong><small>{parent && parent.name + " / "}{nameForWorker(factory, stage.worker)}</small></span>
    </button></li>;
  })}</ul>;
}

export function StageResources({ factory }) {
  const [selected, select] = useState(null);
  const [workflowId, choose] = useState(null);
  const workflows = factory.blueprints.filter(blueprint => !blueprint.conversational);
  const workflow = workflows.find(item => item.id === workflowId) || workflows[0];
  const stage = workflow?.stages.find(item => item.id === selected) || workflow?.stages[0];
  const stageNames = new Map(workflow?.stages.map(item => [item.id, item.name || item.id]));
  const hook = stage && new URLSearchParams({ view: "automation", hookStage: stage.id, hookBlueprint: workflow.id,
    hookEvent: stage.parallel ? "parallel.completed" : stage.kind === "scope" ? "scope.completed"
      : workflow.stages.some(item => item.id === stage.parentId && item.parallel) ? "branch.completed" : "stage.completed" });
  return <section className="panel ops-card">
    <div className="ops-heading"><h2>Stages</h2><a className="secondary" href="#/blueprint"><GitBranch size={15}/> View workflow</a></div>
    {workflows.length > 1 && <label className="ops-compact-field">Workflow<select value={workflow.id} onChange={event => { choose(event.target.value); select(null); }}>
      {workflows.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>}
    {stage ? <div className="ops-stages">
      <StagesList factory={factory} workflow={workflow} selected={stage.id} onSelect={select}/>
      <article className="ops-resource">
        <div className="ops-heading"><div><h3>{stage.name || stage.id}</h3><p><code>{stage.id}</code> · {stage.parallel ? "Parallel scope" : stage.kind === "scope" ? "Nested scope" : "Worker stage"}</p></div>
          {factory.editable && <div className="schedule-actions">
            <a className="secondary" href={"#/factory?" + hook}><Waypoints size={15}/> Add hook</a>
            <a className="primary" href={stageEditorLink(stage.id)}><Workflow size={15}/> Edit stage</a>
          </div>}
        </div>
        {stage.description && <p>{stage.description}</p>}
        <dl className="ops-facts">
          <dt>Worker</dt><dd>{nameForWorker(factory, stage.worker) || "—"}</dd>
          {stage.runner && <><dt>Runner</dt><dd>{stage.runner}</dd></>}
          {stage.inputs && <><dt>Inputs</dt><dd>{stage.inputs}</dd></>}
          {stage.outputs && <><dt>Expected output</dt><dd>{stage.outputs}</dd></>}
          {!!stage.needs?.length && <><dt>Starts after</dt><dd>{stage.needs.map(id => stageNames.get(id) || id).join(", ")}</dd></>}
        </dl>
        {stage.promptFile && <OpenFile path={stage.promptFile}>{factory.editable ? "Edit prompt file" : "Open prompt file"}</OpenFile>}
        {stage.prompt && <details className="ops-details"><summary>Stage prompt</summary><pre>{stage.prompt}</pre></details>}
        {stage.start && <RouteList title="Entry transitions" value={stage.start} stageNames={stageNames}/>}
        <RouteList title="Exit transitions" value={stage.to} stageNames={stageNames}/>
        {!!stage.gates?.length && <div className="ops-stage-details"><h4>Approval gates</h4>
          <ul>{stage.gates.map(gate => <li key={gate.id}><strong>{gate.id}</strong><p>{gate.prompt}</p>
            {gate.when && <small>When {gate.when}</small>}{gate.outputs && <small>{gate.outputs}</small>}</li>)}</ul>
        </div>}
      </article>
    </div> : <div className="ops-empty"><Workflow size={22}/><p>No workflow stages are configured.</p></div>}
  </section>;
}

function RouteList({ title, value, stageNames }) {
  return <div className="ops-stage-details"><h4>{title}</h4>
    <ol>{routes(value).map(({ stage, when }, index) => <li key={index}><strong>{stageNames.get(stage) || (stage === "end" ? "End scope" : stage)}</strong>
      {when && <small>{when}</small>}</li>)}</ol>
  </div>;
}

export function GovernancePolicy({ factory }) {
  const policy = factory.governance ?? {};
  const workerPolicies = policy.workerPolicies ?? [];
  const hooks = list(policy.hooks);
  const anyHooks = hooks.length > 0 || workerPolicies.some(item => list(item.hooks).length > 0);
  return <div className="ops-stack">
    <section className="panel ops-card">
      <div className="ops-heading"><h2>Factory policy</h2><OpenFile path="factory.yaml">{factory.editable ? "Edit policy source" : "Open policy source"}</OpenFile></div>
      <dl className="ops-facts">
        <dt>OpenSpec approval</dt><dd>{policy.requireSpecApproval === true ? "Required" : policy.requireSpecApproval === false ? "Not required by policy" : "Factory workflow default"}</dd>
        <dt>Automatic delivery</dt><dd>{policy.allowAutomaticDelivery === true ? "Allowed" : policy.allowAutomaticDelivery === false ? "Blocked" : "Factory workflow default"}</dd>
        <dt>Network policy</dt><dd>{networkPolicy(policy.networkPolicy)}</dd>
        <dt>Protected paths</dt><dd>{names(policy.protectedPaths) || "None"}</dd>
        <dt>Required secrets</dt><dd>{names(policy.secretNames) || "None"}</dd>
        <dt>Hooks</dt><dd>{names(hooks) || "None"}</dd>
      </dl>
      {anyHooks && <p className="ops-warning">Configured hooks require a runtime that implements them. Runs requiring unsupported hooks are blocked.</p>}
    </section>
    <section className="panel ops-card"><h2>Worker policy</h2>
      {workerPolicies.length ? <div className="ops-table-wrap"><table className="ops-table">
        <thead><tr><th>Worker</th><th>Runner</th><th>Network</th><th>Required secrets</th><th>Tools</th></tr></thead>
        <tbody>{workerPolicies.map(item => <tr key={item.id}>
          <td><a href={sourceLink(`workers/${item.id}/worker.md`)}>{nameForWorker(factory, item.id)}<ArrowUpRight size={13}/></a>
            {!!list(item.hooks).length && <small>Hooks {names(item.hooks)}</small>}</td>
          <td>{item.runner || "Default"}</td><td>{networkPolicy(item.networkPolicy)}</td>
          <td>{names(item.secretNames) || "—"}</td><td>{names(item.tools) || "—"}</td>
        </tr>)}</tbody>
      </table></div> : <div className="ops-empty"><ShieldCheck size={22}/><p>No worker-specific policies reported.</p></div>}
    </section>
  </div>;
}

export function GovernanceAudit({ factoryId }) {
  const [events, setEvents] = useState(null);
  const [error, setError] = useState("");
  const [version, refresh] = useState(0);
  useEffect(() => {
    let stale = false;
    request("/factory-audit?factory=" + encodeURIComponent(factoryId)).then(data => {
      if (!stale) { setEvents(data.events); setError(""); }
    }).catch(failure => { if (!stale) setError(failure.message); });
    return () => { stale = true; };
  }, [factoryId, version]);

  return <section className="panel ops-card">
    <div className="ops-heading"><h2>Audit trail</h2>
      <button type="button" className="secondary" onClick={() => refresh(value => value + 1)}><RefreshCw size={15}/> Refresh</button></div>
    {error && <p className="error" role="alert"><CircleAlert size={15}/>{error}</p>}
    {!events && !error && <p role="status">Loading audit trail…</p>}
    {events?.length === 0 && <div className="ops-empty"><ShieldCheck size={22}/><p>No audit events recorded for this factory.</p></div>}
    {!!events?.length && <div className="ops-table-wrap"><table className="ops-table">
      <thead><tr><th>Time</th><th>Event</th><th>Details</th></tr></thead>
      <tbody>{events.map((event, index) => <tr key={event.id ?? index}>
        <td>{event.time ? new Date(event.time).toLocaleString() : "—"}</td><td><code>{event.type}</code></td>
        <td>{event.message}{event.data?.threadId && <small><a href={"#/threads/" + encodeURIComponent(event.data.threadId)}>Open thread<ArrowUpRight size={13}/></a></small>}</td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}
