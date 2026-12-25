import React, { useEffect, useState } from "react";
import { CalendarClock, CircleAlert, Play, Plus } from "lucide-react";
import { request } from "./client";

const date = (value) => value ? new Date(value).toLocaleString() : "—";
const slug = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

function ScheduleForm({ factory, options, save, busy }) {
  const [choice, select] = useState("");
  const [name, setName] = useState("");
  const tool = choice.startsWith("tool:") ? options.tools[Number(choice.slice(5))] : null;
  return <form className="schedule-form" onSubmit={(event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const action = choice.startsWith("feed:") ? { source: choice.slice(5) } : {};
    if (tool) {
      try {
        const args = JSON.parse(data.arguments || "{}");
        action.poll = { ...tool, arguments: args, itemsPath: data.itemsPath, idPath: data.idPath || "id" };
      } catch {
        save(null, "Tool arguments must be valid JSON.");
        return;
      }
    }
    save({ id: slug(name), name, cron: data.cron, timezone: data.timezone, blueprintId: data.blueprintId,
      projectId: data.projectId, prompt: data.prompt, enabled: data.enabled === "on", ...action });
  }}>
    <label>Schedule name<input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} placeholder="Jira intake"/></label>
    <label>Action<select value={choice} onChange={(event) => select(event.target.value)}>
      <option value="">Start workflow</option>
      {options.sources.map((source) => <option key={source} value={"feed:" + source}>Poll feed · {source}</option>)}
      {options.tools.map((item, index) => <option key={item.kind + item.tool} value={"tool:" + index}>Poll tool · {item.tool}</option>)}
    </select></label>
    <label>Cron<input name="cron" required defaultValue="*/15 * * * *" placeholder="*/15 * * * *"/></label>
    <label>Timezone<input name="timezone" required defaultValue="UTC" placeholder="America/Chicago"/></label>
    <label>Workflow or worker<select name="blueprintId">{factory.blueprints.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></label>
    <label>Repository<select name="projectId"><option value="">New workspace</option>{factory.projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></label>
    {tool && <>
      <label>Result array path<input name="itemsPath" placeholder="items"/></label>
      <label>Event ID path<input name="idPath" defaultValue="id"/></label>
      <label className="schedule-wide">Tool arguments<textarea name="arguments" rows={3} defaultValue="{}" spellCheck={false}/></label>
    </>}
    <label className="schedule-wide">Instructions<textarea name="prompt" required rows={3} maxLength={8000} placeholder="Describe what should happen for each matching event."/></label>
    <div className="schedule-wide schedule-actions"><label><input type="checkbox" name="enabled"/> Enable when saved</label>
      <button className="primary" disabled={busy}><CalendarClock size={15}/> Save schedule</button></div>
  </form>;
}

export default function AutomationStudio({ factory, onChanged, onRun }) {
  const endpoint = "/factories/" + encodeURIComponent(factory.id);
  const [creating, create] = useState(false);
  const [busy, setBusy] = useState("");
  const [options, setOptions] = useState({ sources: [], tools: [] });
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!creating) return;
    let alive = true;
    request(endpoint + "/automation-options").then((result) => { if (alive) setOptions(result); })
      .catch((failure) => { if (alive) setError(failure.message); });
    return () => { alive = false; };
  }, [creating, endpoint, factory.revision]);

  async function save(data, message) {
    setError("");
    setNotice("");
    if (!data) { setError(message); return; }
    if (!data.id) { setError("Use a name with letters or numbers."); return; }
    if (factory.automations?.some(({ id }) => id === data.id)) {
      setError("This schedule already exists. Edit its automation file in Studio or choose a new name.");
      return;
    }
    setBusy("save");
    try {
      const { id, ...body } = data;
      await request(endpoint + "/automations/" + id, { ...body, revision: factory.revision }, "PUT");
      create(false);
      setNotice("Schedule saved.");
      onChanged?.();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(""); }
  }

  async function run(id) {
    setError("");
    setNotice("");
    setBusy(id);
    try {
      const result = await request(endpoint + "/automations/" + encodeURIComponent(id) + "/run", {});
      if (result.threads.length === 1) onRun(result.threads[0].id);
      else setNotice("Matched " + result.matched + " events. Started " + result.created + " new threads.");
      onChanged?.();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(""); }
  }

  async function toggle(rule) {
    setError("");
    setNotice("");
    setBusy(rule.id);
    try {
      await request(endpoint + "/automations/" + encodeURIComponent(rule.id),
        { revision: factory.revision, enabled: !rule.enabled }, "PATCH");
      setNotice(rule.enabled ? "Schedule paused." : "Schedule enabled.");
      onChanged?.();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(""); }
  }

  return <section className="panel configuration schedule-panel">
    <div className="section-heading"><div><h2>Automations</h2><p>Schedule workflows or poll a connected tool for new work.</p></div>
      {factory.editable && <button className="secondary" onClick={() => { create(!creating); setError(""); }}><Plus size={15}/>{creating ? "Close" : "New schedule"}</button>}
    </div>
    {creating && <ScheduleForm factory={factory} options={options} save={save} busy={Boolean(busy)}/>}
    {factory.automations?.length > 0 ? <ul className="automation-list">{factory.automations.map((rule) => <li key={rule.id}>
      <div><strong>{rule.name}</strong><small>{rule.source || rule.poll?.tool || "Workflow"} · {rule.enabled ? rule.nextAt ? "Next " + date(rule.nextAt) : "On demand" : "Paused"}</small>
        {rule.lastPoll && <small>{rule.lastPoll.status === "failed" ? rule.lastPoll.error : rule.lastPoll.status === "polling"
          ? "Polling…" : "Last poll started " + rule.lastPoll.created + " threads"}</small>}</div>
      <div className="schedule-actions">
        {factory.editable && <button className="secondary" disabled={Boolean(busy)} onClick={() => toggle(rule)}>{rule.enabled ? "Pause" : "Enable"}</button>}
        {rule.enabled && <button className="secondary" disabled={Boolean(busy)} onClick={() => run(rule.id)}><Play size={14}/> Run now</button>}
      </div>
    </li>)}</ul> : !creating && <p>No schedules yet. {factory.editable ? "Create one here or add an automation source file." : "Create an editable factory to schedule work."}</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p className="error" role="alert"><CircleAlert size={16}/>{error}</p>}
  </section>;
}
