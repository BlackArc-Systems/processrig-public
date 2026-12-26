import React, { useId, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight, Diamond, FileText, FolderTree, GitBranch, Plus, Trash2, Workflow } from "lucide-react";
import { isMap, parseDocument } from "yaml";
import "./blueprint-editor.css";

const rootPath = ["blueprint"];
const reserved = new Set(["start", "end", "foreman", "__proto__", "constructor", "prototype"]);
const internalName = /^[^/\u0000-\u001f\u007f]+$/;

function readBlueprint(text) {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(doc.errors[0].message);
  const config = doc.toJS({ maxAliasCount: 0 });
  if (!isMap(doc.getIn([...rootPath, "stages"], true)) || !isMap(doc.getIn([...rootPath, "start"], true))) {
    throw new Error("Visual editing requires a valid inline blueprint.");
  }
  return { doc, blueprint: config.blueprint };
}

function edges(value) {
  if (Array.isArray(value)) return value;
  return typeof value === "string" ? [{ stage: value }] : [];
}

function allIds(scope, result = new Set()) {
  for (const [id, stage] of Object.entries(scope?.stages ?? {})) {
    result.add(id);
    if (stage?.stages) allIds(stage, result);
  }
  return result;
}

function freeId(ids, stem) {
  let id = stem;
  let suffix = 2;
  while (ids.has(id)) id = stem + "-" + suffix++;
  ids.add(id);
  return id;
}

function scopeForStage(scope, id, trail = []) {
  if (Object.hasOwn(scope?.stages ?? {}, id)) return trail;
  for (const [key, stage] of Object.entries(scope?.stages ?? {})) {
    if (!stage?.stages) continue;
    const found = scopeForStage(stage, id, [...trail, key]);
    if (found) return found;
  }
  return null;
}

function validId(id) {
  return typeof id === "string" && internalName.test(id) && id.trim() !== "" && !reserved.has(id);
}

function stageName(id) {
  return id[0].toUpperCase() + id.slice(1).replace(/[-_]+/g, " ");
}

function replaceReferences(doc, scopePath, scope, oldId, nextId, except) {
  const referencePaths = [[...scopePath, "start", "to"], ...Object.keys(scope.stages).filter(id => id !== except)
    .map(id => [...scopePath, "stages", id, "to"])];
  for (const path of referencePaths) {
    const value = doc.getIn(path);
    if (value === oldId) doc.setIn(path, nextId === "end" && path.at(-2) === "start" ? Object.keys(scope.stages).find(id => id !== except) : nextId);
    if (Array.isArray(value?.items)) {
      for (const [index, item] of value.items.entries()) {
        if (item.get?.("stage") !== oldId) continue;
        const replacement = nextId === "end" && path.at(-2) === "start" ? Object.keys(scope.stages).find(id => id !== except) : nextId;
        doc.setIn([...path, index, "stage"], replacement);
      }
    }
  }
  for (const [id, stage] of Object.entries(scope.stages)) {
    if (id !== except && stage?.["x-blackarc"]?.rejectTo === oldId) {
      const path = [...scopePath, "stages", id, "x-blackarc", "rejectTo"];
      if (except) doc.deleteIn(path);
      else doc.setIn(path, nextId);
    }
    const dependencies = stage?.["x-blackarc"]?.needs;
    if (id === except || !dependencies?.includes(oldId)) continue;
    const updated = dependencies.flatMap(item => item === oldId ? (except ? [] : [nextId]) : [item]);
    const path = [...scopePath, "stages", id, "x-blackarc", "needs"];
    if (updated.length) doc.setIn(path, updated);
    else doc.deleteIn(path);
  }
}

function renameMapKey(doc, path, oldId, newId) {
  const pair = doc.getIn(path, true)?.items.find(item => item.key?.value === oldId);
  if (!pair) throw new Error("The source entry no longer exists.");
  pair.key.value = newId;
}

function reachableStages(scope) {
  const visited = new Set();
  const pending = edges(scope.start?.to).map(edge => edge.stage).reverse();
  while (pending.length) {
    const id = pending.pop();
    if (visited.has(id) || !Object.hasOwn(scope.stages, id)) continue;
    visited.add(id);
    pending.push(...edges(scope.stages[id]?.to).map(edge => edge.stage).reverse());
  }
  return visited;
}

function EntrySelect({ value, options, label, onChange }) {
  return <select aria-label={label} value={value ?? ""} onChange={event => onChange(event.target.value)}>
    {value == null && <option value="" disabled>Select a stage</option>}
    {value != null && !options.includes(value) && <option value={value}>{value} (missing)</option>}
    {options.map(id => <option key={id} value={id}>{id === "end" ? "End scope" : id}</option>)}
  </select>;
}

function RouteEditor({ title, value, targets, onChange }) {
  const conditional = Array.isArray(value);
  const choices = edges(value);
  function move(from, to) {
    const updated = choices.slice();
    updated.splice(to, 0, updated.splice(from, 1)[0]);
    onChange(updated);
  }
  return <section className="be-card be-routes" aria-label={title}>
    <div className="be-card-title"><GitBranch size={16}/><h4>{title}</h4>
      <label className="be-inline" title={choices.length > 1 ? "Remove extra routes before switching to one target." : undefined}>
        <input type="checkbox" checked={conditional} disabled={choices.length > 1 || targets.length === 0} onChange={event => onChange(event.target.checked
        ? [{ stage: choices[0]?.stage ?? targets[0], when: "" }]
        : choices[0]?.stage ?? targets[0])}/> Conditional</label>
    </div>
    {conditional ? <>
      <ol>{choices.map(({ stage, when }, index) => <li key={index}>
        <label>Target<EntrySelect value={stage} options={targets} label={`${title} target ${index + 1}`} onChange={next => onChange(choices.map((item, i) => i === index ? { ...item, stage: next } : item))}/></label>
        <label>Condition<input value={when ?? ""} aria-label={`${title} condition ${index + 1}`} placeholder="e.g. All checks passed"
          onChange={event => onChange(choices.map((item, i) => i === index ? { ...item, when: event.target.value } : item))}/></label>
        <div className="be-route-actions">
          <button type="button" className="be-icon" title="Move transition earlier" aria-label={`Move ${title.toLowerCase()} transition ${index + 1} earlier`} disabled={index === 0}
            onClick={() => move(index, index - 1)}><ArrowUp size={13}/></button>
          <button type="button" className="be-icon" title="Move transition later" aria-label={`Move ${title.toLowerCase()} transition ${index + 1} later`} disabled={index === choices.length - 1}
            onClick={() => move(index, index + 1)}><ArrowDown size={13}/></button>
          <button type="button" className="be-icon" title="Remove transition" aria-label={`Remove ${title.toLowerCase()} transition ${index + 1}`} disabled={choices.length <= 1}
            onClick={() => onChange(choices.filter((item, i) => i !== index))}><Trash2 size={13}/></button>
        </div>
      </li>)}</ol>
      <button type="button" className="be-button" onClick={() => onChange([...choices, { stage: targets[0], when: "" }])}><Plus size={14}/> Add transition</button>
    </> : <label>Target<EntrySelect value={choices[0]?.stage} options={targets} label={`${title} target`} onChange={onChange}/></label>}
  </section>;
}

function Rename({ id, label, onRename }) {
  const [draft, setDraft] = useState(id);
  return <div className="be-rename">
    <label>{label}<input value={draft} onChange={event => setDraft(event.target.value)}/></label>
    <button type="button" className="be-button" disabled={!draft.trim() || draft.trim() === id} onClick={() => onRename(draft.trim())}>Rename</button>
  </div>;
}

function Gates({ gates, setField, onRename }) {
  const entries = Object.entries(gates ?? {});
  return <section className="be-card be-gates" aria-label="Approval gates">
    <div className="be-card-title"><Diamond size={16}/><h4>Approval gates</h4>
      <button type="button" className="be-button" onClick={() => {
        const id = freeId(new Set(entries.map(([gateId]) => gateId)), "approval");
        setField(["gates", id], { prompt: "Approve this stage to continue?", outputs: "Approval or rejection with feedback." });
      }}><Plus size={14}/> Add gate</button>
    </div>
    {entries.length === 0 && <p>No approval gates.</p>}
    {entries.map(([id, gate]) => <details key={id} open>
      <summary>{id}</summary>
      <div className="be-gate-fields">
        <Rename key={id} id={id} label="Gate ID" onRename={next => onRename(id, next)}/>
        <label>Review prompt<textarea rows={2} value={gate.prompt ?? ""} onChange={event => setField(["gates", id, "prompt"], event.target.value)}/></label>
        <label>Gate opens when<input value={gate.when ?? ""} placeholder="Always" onChange={event => setField(["gates", id, "when"], event.target.value || undefined)}/></label>
        <label>Expected decision<textarea rows={2} value={gate.outputs ?? ""} onChange={event => setField(["gates", id, "outputs"], event.target.value)}/></label>
        <button type="button" className="be-button be-delete" onClick={() => setField(entries.length === 1 ? ["gates"] : ["gates", id], undefined)}><Trash2 size={14}/> Remove gate</button>
      </div>
    </details>)}
  </section>;
}

function StagePrompt({ value, files, onChange }) {
  const fileMode = typeof value === "object" && value !== null;
  const choices = Object.keys(files).filter(path => path.endsWith(".md"));
  return <div className="be-prompt">
    <label>Prompt source<select value={fileMode ? "file" : "inline"} onChange={event => onChange(event.target.value === "file"
      ? { file: choices.find(path => path.startsWith("stages/")) || choices[0] || "stages/prompt.md" }
      : "Describe the work this stage must complete.")}>
      <option value="inline">Inline prompt</option><option value="file">Prompt file</option>
    </select></label>
    {fileMode ? <label>Prompt file path<input value={value.file ?? ""} onChange={event => onChange({ ...value, file: event.target.value })}/></label>
      : <label>Stage prompt<textarea rows={4} value={value ?? ""} onChange={event => onChange(event.target.value)}/></label>}
  </div>;
}

function StageInspector({ id, stage, files, workerIds, targets, parallel, specification, onDrill, onRename, remove, setField, renameGate }) {
  const isScope = Boolean(stage.stages);
  const dependencies = stage["x-blackarc"]?.needs ?? [];
  return <div className="be-inspector">
    <div className="be-inspector-heading">
      <div><small>{isScope ? "Nested scope" : "Worker stage"}</small><h3>{stage.displayName || id}</h3></div>
      {isScope && <button type="button" className="be-button" onClick={onDrill}><FolderTree size={15}/> Open scope<ChevronRight size={14}/></button>}
    </div>
    <div className="be-card be-stage-fields">
      <Rename key={id} id={id} label="Stage ID" onRename={onRename}/>
      <div className="be-two">
        <label>Display name<input value={stage.displayName ?? ""} placeholder={id} onChange={event => setField(["displayName"], event.target.value || undefined)}/></label>
        <label>Worker<select value={stage.worker ?? ""} onChange={event => setField(["worker"], event.target.value)}>
          {!workerIds.includes(stage.worker) && <option value={stage.worker ?? ""}>{stage.worker || "Select a worker"}</option>}
          {workerIds.map(worker => <option key={worker} value={worker}>{worker}</option>)}
        </select></label>
      </div>
      <label>Description<textarea rows={2} value={stage.description ?? ""} onChange={event => setField(["description"], event.target.value || undefined)}/></label>
      <div className="be-two">
        <label>Inputs<textarea rows={2} value={stage.inputs ?? ""} onChange={event => setField(["inputs"], event.target.value || undefined)}/></label>
        <label>Expected output<textarea rows={2} value={stage.outputs ?? ""} onChange={event => setField(["outputs"], event.target.value || undefined)}/></label>
      </div>
      {!isScope && <StagePrompt value={stage.prompt} files={files} onChange={value => setField(["prompt"], value)}/>}
      {!parallel && isScope && <label className="be-inline">
        <input type="checkbox" checked={stage["x-blackarc"]?.parallel === true} onChange={event => setField(["x-blackarc", "parallel"], event.target.checked || undefined)}/>
        Run branches in parallel
      </label>}
      {parallel && <fieldset className="be-dependencies"><legend>Starts after</legend>
        {targets.filter(target => target !== "end" && target !== id).map(target => <label key={target} className="be-inline">
          <input type="checkbox" checked={dependencies.includes(target)} onChange={event => {
            const updated = event.target.checked ? [...dependencies, target] : dependencies.filter(item => item !== target);
            setField(["x-blackarc", "needs"], updated.length ? updated : undefined);
          }}/>{target}
        </label>)}
      </fieldset>}
      {remove && <button type="button" className="be-button be-delete" onClick={remove}><Trash2 size={14}/> Remove stage</button>}
    </div>
    {!parallel && <RouteEditor title={isScope ? "Scope exit" : "Stage exit"} value={stage.to} targets={targets} onChange={value => setField(["to"], value)}/>}
    {!parallel && <Gates gates={stage.gates} setField={setField} onRename={renameGate}/>}
    {!parallel && !specification && Boolean(Object.keys(stage.gates ?? {}).length) &&
      <div className="be-card"><label>When rejected<select value={stage["x-blackarc"]?.rejectTo ?? ""}
        onChange={event => setField(["x-blackarc", "rejectTo"], event.target.value || undefined)}>
        <option value="">Use default rejection behavior</option>
        {targets.filter(target => target !== "end" && target !== id).map(target => <option key={target} value={target}>Return to {target}</option>)}
      </select></label></div>}
  </div>;
}

function AddStage({ workerExists, allowScopes, canAttach, add }) {
  const [kind, setKind] = useState("stage");
  const inputId = useId();
  return <div className="be-add">
    {allowScopes && <label className="sr-only" htmlFor={inputId}>Stage type</label>}
    {allowScopes && <select id={inputId} value={kind} onChange={event => setKind(event.target.value)}>
      <option value="stage">Worker stage</option><option value="scope">Nested scope</option><option value="parallel">Parallel scope</option>
    </select>}
    <button type="button" className="be-button" disabled={!workerExists} onClick={() => add(allowScopes ? kind : "stage")}><Plus size={14}/> {canAttach ? "Add after selected" : "Add stage"}</button>
  </div>;
}

export default function BlueprintEditor({ text, files, onChange, initialStage, availableWorkers = [], disabled = false }) {
  const parsed = useMemo(() => {
    try { return readBlueprint(text); } catch (failure) { return { error: failure.message }; }
  }, [text]);
  const [trail, setTrail] = useState(() => initialStage ? scopeForStage(parsed.blueprint, initialStage) ?? [] : []);
  const [selected, setSelected] = useState(initialStage ?? null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  if (parsed.error) return <div className="be-empty" role="alert"><FileText size={20}/><div><strong>Open Source files to fix the blueprint</strong><p>{parsed.error}</p></div></div>;

  const { doc, blueprint } = parsed;
  const specDriven = doc.getIn(["x-blackarc", "specDriven"]) === true;
  const specStage = doc.getIn(["x-blackarc", "specStage"]);
  const workerIds = [...new Set([
    ...Object.keys(files).map(path => /^workers\/([^/]+)\/worker\.md$/.exec(path)?.[1]).filter(Boolean),
    ...availableWorkers.map(worker => worker.id.replace(/^@/, "")),
  ])].sort();
  const scope = trail.reduce((value, id) => value?.stages?.[id], blueprint);
  const parallel = scope?.["x-blackarc"]?.parallel === true;
  const scopePath = [...rootPath, ...trail.flatMap(id => ["stages", id])];
  const sourceOrder = Object.keys(scope?.stages ?? {});
  const reachable = scope && !parallel ? reachableStages(scope) : new Set(sourceOrder);
  const unreachable = sourceOrder.filter(id => !reachable.has(id));
  const stages = [...reachable, ...unreachable];
  const activeId = stages.includes(selected) ? selected : stages[0];
  const active = scope?.stages?.[activeId];
  const stagePath = [...scopePath, "stages", activeId];
  const canAttach = !parallel && typeof active?.to === "string";

  function mutate(update, notice = "") {
    setMessage("");
    setError("");
    try {
      const next = doc.clone();
      update(next);
      onChange(next.toString());
      if (notice) setMessage(notice);
      return true;
    } catch (failure) {
      setError(failure.message);
      return false;
    }
  }

  function add(kind) {
    const ids = allIds(blueprint);
    const id = freeId(ids, kind === "stage" ? "new-stage" : kind === "parallel" ? "parallel-scope" : "nested-scope");
    const worker = active?.worker || scope.worker || workerIds[0];
    const following = canAttach ? active.to : "end";
    const stage = { worker, displayName: stageName(id), to: following };
    if (kind === "stage") stage.prompt = "Describe the work this stage must complete.";
    else {
      const childId = freeId(ids, id + "-work");
      stage.start = { to: childId };
      stage.stages = { [childId]: { worker, prompt: "Describe the work this branch must complete.", to: "end" } };
      if (kind === "parallel") {
        const secondId = freeId(ids, id + "-review");
        stage.stages[secondId] = { worker, prompt: "Review the requested work and report findings independently.", to: "end" };
        stage["x-blackarc"] = { parallel: true };
      }
    }
    if (mutate(next => {
      next.setIn([...scopePath, "stages", id], stage);
      if (canAttach) next.setIn([...stagePath, "to"], id);
      if (stages.length === 0) next.setIn([...scopePath, "start", "to"], id);
    }, canAttach || parallel || stages.length === 0 ? "Stage added to the draft." : "Stage added. Connect a transition to reach this stage.")) setSelected(id);
  }

  function rename(id) {
    if (!validId(id) || allIds(blueprint).has(id)) {
      setError("Use a unique stage ID without slashes or reserved names.");
      return;
    }
    if (mutate(next => {
      replaceReferences(next, scopePath, scope, activeId, id);
      if (!trail.length && specStage === activeId) next.setIn(["x-blackarc", "specStage"], id);
      renameMapKey(next, [...scopePath, "stages"], activeId, id);
    }, "Stage ID and its transition references updated.")) setSelected(id);
  }

  function remove() {
    if (!trail.length && specStage === activeId) {
      setError("Choose another specification stage before removing this stage.");
      return;
    }
    const to = typeof active.to === "string" && active.to !== activeId ? active.to : "end";
    mutate(next => {
      replaceReferences(next, scopePath, scope, activeId, to, activeId);
      next.deleteIn(stagePath);
    }, "Stage removed from the draft. Review its incoming and outgoing paths.");
    setSelected(null);
  }

  function renameGate(oldId, id) {
    if (!validId(id) || Object.hasOwn(active.gates, id)) {
      setError("Use a unique gate ID.");
      return;
    }
    mutate(next => renameMapKey(next, [...stagePath, "gates"], oldId, id));
  }

  function setField(path, value) {
    if (path.join("/") === "x-blackarc/parallel") {
      const children = Object.values(active.stages);
      if (value && children.some(child => child.stages || child.gates || child.to !== "end")) {
        setError("Open the scope and give each branch a worker prompt and an End scope exit. Move approval gates to the containing scope.");
        return;
      }
      if (!value && children.some(child => child["x-blackarc"]?.needs?.length)) {
        setError("Clear branch dependencies inside the scope before switching to sequential execution.");
        return;
      }
    }
    mutate(next => {
      if (value === undefined) next.deleteIn([...stagePath, ...path]);
      else next.setIn([...stagePath, ...path], value);
    });
  }

  return <fieldset className="be-editor" disabled={disabled}>
    <div className="be-top">
      <Workflow size={18}/>
      <div><h3>Workflow blueprint</h3><p>Changes update the factory.yaml draft.</p></div>
    </div>
    {trail.length > 0 && <div className="be-crumbs" aria-label="Workflow scope">
      <button type="button" className="be-button" onClick={() => { setTrail([]); setSelected(trail[0]); }}>Root workflow</button>
      {trail.map((id, index) => <React.Fragment key={id}><ChevronRight size={13}/>
        {index === trail.length - 1 ? <strong>{id}</strong> : <button type="button" className="be-button" onClick={() => {
          setTrail(trail.slice(0, index + 1));
          setSelected(trail[index + 1]);
        }}>{id}</button>}
      </React.Fragment>)}
    </div>}
    {message && <p className="be-message" role="status">{message}</p>}
    {error && <p className="be-error" role="alert">{error}</p>}
    {unreachable.length > 0 && <p className="be-warning" role="status">Add an incoming transition for {unreachable.join(", ")}.</p>}
    {!scope ? <div className="be-empty">This scope no longer exists in the draft.</div> : <div className="be-workbench">
      <div className="be-directory">
        <h4>{parallel ? "Parallel branches" : "Stages"}</h4>
        {!trail.length && <div className="be-card">
          <label className="be-inline"><input type="checkbox" checked={specDriven} onChange={event => mutate(next => {
            next.setIn(["x-blackarc", "specDriven"], event.target.checked);
            if (!event.target.checked) next.deleteIn(["x-blackarc", "specStage"]);
          })}/> Require an OpenSpec approval</label>
          {specDriven && <label>Specification stage<select value={specStage ?? ""} onChange={event => mutate(next => {
            if (event.target.value) next.setIn(["x-blackarc", "specStage"], event.target.value);
            else next.deleteIn(["x-blackarc", "specStage"]);
          })}>
            <option value="">Use workflow entry</option>
            {stages.filter(id => !scope.stages[id]?.stages).map(id => <option key={id} value={id}>{scope.stages[id].displayName || id}</option>)}
          </select></label>}
        </div>}
        {!parallel ? <RouteEditor title="Workflow entry" value={scope.start?.to} targets={stages} onChange={value => mutate(next => next.setIn([...scopePath, "start", "to"], value))}/>
          : <p className="be-parallel-note">Branches start independently or wait for selected dependencies.</p>}
        <ul>
          {stages.map(id => {
            const stage = scope.stages[id];
            const Icon = stage?.stages ? FolderTree : FileText;
            return <li key={id}><button type="button" className="be-stage-pick" aria-pressed={id === activeId} onClick={() => { setSelected(id); setError(""); setMessage(""); }}>
              <Icon size={15}/><span><strong>{stage?.displayName || id}</strong><small>{stage?.worker}</small></span>
              {stage?.gates && <Diamond size={13} className="be-gate-mark" aria-label="Has approval gates"/>}
            </button></li>;
          })}
        </ul>
        <AddStage workerExists={workerIds.length > 0} allowScopes={!parallel} canAttach={canAttach} add={add}/>
      </div>
      {active ? <StageInspector key={activeId} id={activeId} stage={active} files={files} workerIds={workerIds}
        specification={specDriven && !trail.length && (specStage ?? scope.start?.to) === activeId}
        targets={[...stages, "end"]} parallel={parallel} setField={setField} onRename={rename} renameGate={renameGate}
        remove={stages.length > (parallel ? 2 : 1) ? remove : null}
        onDrill={() => { setTrail([...trail, activeId]); setSelected(null); setMessage(""); setError(""); }}/>
        : <p className="be-empty">Add a stage to start editing.</p>}
    </div>}
  </fieldset>;
}
