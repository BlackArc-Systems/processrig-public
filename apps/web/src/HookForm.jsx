import React, { useState } from "react";
import { Waypoints } from "lucide-react";
import { joinEvents, lifecycleEvents, outputEvents } from "../../../packages/automation/src/lifecycle.mjs";

export default function HookForm({ factory, targets, rule, preset, busy, save }) {
  const trigger = rule?.hooks[0] ?? preset;
  const [event, setEvent] = useState(Object.hasOwn(lifecycleEvents, trigger?.event) ? trigger.event : "stage.completed");
  const [source, setSource] = useState(trigger?.filter.blueprint ?? "");
  const [destination, setDestination] = useState(rule?.targetFactory ?? factory.id);
  const target = targets.find(({ id }) => id === destination) ?? (destination === factory.id ? factory : null);
  const workflow = factory.blueprints.find(({ id }) => id === source);
  const stages = workflow?.stages ?? [...new Map(factory.blueprints.flatMap(({ stages }) =>
    stages.map((stage) => [stage.id, stage]))).values()];
  const canWait = joinEvents.includes(event);
  const canShare = outputEvents.includes(event);

  return <form className="schedule-form hook-form" onSubmit={(submission) => {
    submission.preventDefault();
    const data = Object.fromEntries(new FormData(submission.currentTarget));
    const filter = {};
    for (const key of ["blueprint", "stage", "worker", "tool", "gate"]) {
      if (data[key]?.trim()) filter[key] = data[key].trim();
    }
    if (data.ok) filter.ok = data.ok === "success";
    save({ name: data.name, enabled: data.enabled === "on", blueprintId: data.targetWorkflow,
      projectId: data.projectId, prompt: data.prompt, hook: {
        event, filter, targetFactory: destination, waitForCompletion: canWait && data.wait === "wait",
        includeOutput: canShare && data.includeOutput === "on",
      } }, rule?.id);
  }}>
    <h3 className="schedule-wide">When this happens</h3>
    <label>Hook name<input name="name" required maxLength={120} defaultValue={rule?.name} placeholder="Run quality review"/></label>
    <label>Event<select value={event} onChange={(change) => setEvent(change.target.value)}>
      {Object.entries(lifecycleEvents).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    <label>Source workflow<select name="blueprint" value={source} onChange={(change) => setSource(change.target.value)}>
      <option value="">Any workflow</option>
      {factory.blueprints.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    <label>Source stage<select name="stage" key={source} defaultValue={trigger?.filter.stage ?? ""}>
      <option value="">Any stage</option>
      {stages.map(({ id, name }) => <option key={id} value={id}>{name} · {id}</option>)}
    </select></label>
    <label>Worker<select name="worker" defaultValue={trigger?.filter.worker ?? ""}>
      <option value="">Any worker</option>
      {factory.workers.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    {event.startsWith("tool.") && <label>Tool name<input name="tool" defaultValue={trigger?.filter.tool} placeholder="Any tool, or enter a name"/></label>}
    {event.startsWith("gate.") && <label>Gate ID<input name="gate" defaultValue={trigger?.filter.gate} placeholder="Any gate, or enter an ID"/></label>}
    {["tool.finished", "model.finished"].includes(event) && <label>Result<select name="ok"
      defaultValue={trigger?.filter.ok === undefined ? "" : trigger.filter.ok ? "success" : "failure"}>
      <option value="">Any result</option><option value="success">Succeeded</option><option value="failure">Failed</option>
    </select></label>}
    <h3 className="schedule-wide">Start this run</h3>
    <label>Target factory<select value={destination} onChange={(change) => setDestination(change.target.value)}>
      <option value={factory.id}>{factory.name} (current)</option>
      {targets.filter(({ id }) => id !== factory.id).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    <label>Workflow or worker<select name="targetWorkflow" required key={destination} defaultValue={rule?.blueprintId ?? ""}>
      <option value="" disabled>Choose a workflow or worker</option>
      {target?.blueprints.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    <label>Repository<select name="projectId" key={destination} defaultValue={rule?.projectId ?? ""}>
      <option value="">Use target default</option>
      {target?.projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    {canWait && <label>Parent workflow<select name="wait" defaultValue={rule?.waitForCompletion ? "wait" : "continue"}>
      <option value="continue">Continue in background</option><option value="wait">Wait for the child to complete</option>
    </select></label>}
    <label className="schedule-wide">Instructions<textarea name="prompt" required rows={3} maxLength={8000}
      defaultValue={rule?.prompt} placeholder="Tell the target workflow what to do with this event."/></label>
    {canShare && <label className="schedule-wide hook-check"><input type="checkbox" name="includeOutput"
      defaultChecked={rule?.includeOutput}/> Send source output to the target</label>}
    <div className="schedule-wide schedule-actions"><label><input type="checkbox" name="enabled"
      defaultChecked={rule?.enabled ?? false}/> Enable when saved</label>
      <button className="primary" disabled={busy}><Waypoints size={15}/> Save hook</button></div>
  </form>;
}
