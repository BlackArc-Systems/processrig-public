import React, { useEffect, useState } from "react";
import { CalendarClock, CircleAlert, Play, Plus, Waypoints } from "lucide-react";
import { request } from "./client";
import HookForm from "./HookForm";
import ScheduleFields from "./ScheduleFields";
import { isLifecycleOnly, lifecycleEvents } from "../../../packages/automation/src/lifecycle.mjs";

const date = (value) => value ? new Date(value).toLocaleString() : "—";
const slug = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

function ScheduleForm({ factory, options, save, busy, webhook = false }) {
  const [choice, select] = useState("");
  const [name, setName] = useState("");
  const tool = choice.startsWith("tool:") ? options.tools[Number(choice.slice(5))] : null;
  const gmail = tool?.kind === "composio" && tool.tool === "GMAIL_FETCH_EMAILS";
  return <form className="schedule-form" onSubmit={(event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (!webhook && !data.cron) { save(null, "Select at least one day."); return; }
    const action = webhook ? { webhookSource: data.webhookSource } : choice.startsWith("feed:") ? { source: choice.slice(5) } : {};
    if (gmail) {
      const query = data.gmailQuery?.trim();
      if (!query) { save(null, "Enter a mailbox search filter."); return; }
      action.poll = { ...tool, arguments: { query, max_results: Number(data.gmailLimit), verbose: false, include_payload: false },
        itemsPath: "messages", idPath: "messageId", titlePath: "subject", promptPath: "snippet" };
    } else if (tool) {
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
    <label>{webhook ? "Automation name" : "Schedule name"}<input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} placeholder={webhook ? "Inbound ticket" : "Jira intake"}/></label>
    {webhook ? <label>Webhook source<select name="webhookSource" required>
      {factory.webhooks.map(({ id, enabled }) => <option key={id} value={id}>{id}{!enabled ? " (disabled)" : ""}</option>)}
    </select></label> : <label>Action<select aria-label="Action" value={choice} onChange={(event) => select(event.target.value)}>
      <option value="">Start workflow</option>
      {options.sources.map((source) => <option key={source} value={"feed:" + source}>Poll feed · {source}</option>)}
      {options.tools.map((item, index) => <option key={item.kind + item.tool} value={"tool:" + index}>
        {item.tool === "GMAIL_FETCH_EMAILS" ? "Poll Gmail · Search email" : "Poll tool · " + item.tool}
      </option>)}
    </select></label>}
    {!webhook && <ScheduleFields/>}
    <label>Workflow or worker<select name="blueprintId" aria-label="Workflow or worker">{factory.blueprints.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></label>
    <label>Repository<select name="projectId" aria-label="Repository"><option value="">New workspace</option>{factory.projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></label>
    {gmail && <>
      <label>Gmail search filter<input name="gmailQuery" required defaultValue="label:rfq newer_than:7d"/></label>
      <label>Messages per poll<select name="gmailLimit" defaultValue="20">
        {[5, 10, 20, 50].map((limit) => <option key={limit} value={limit}>{limit}</option>)}
      </select></label>
    </>}
    {tool && !gmail && <>
      <label>Result array path<input name="itemsPath" placeholder="items"/></label>
      <label>Event ID path<input name="idPath" defaultValue="id"/></label>
      <label className="schedule-wide">Tool arguments<textarea name="arguments" rows={3} defaultValue="{}" spellCheck={false}/></label>
    </>}
    <label className="schedule-wide">Instructions<textarea name="prompt" required rows={3} maxLength={8000} placeholder="Describe what should happen for each matching event."/></label>
    <div className="schedule-wide schedule-actions"><label><input type="checkbox" name="enabled"/> Enable when saved</label>
      <button className="primary" disabled={busy}><CalendarClock size={15}/> {webhook ? "Save webhook automation" : "Save schedule"}</button></div>
  </form>;
}

export default function AutomationStudio({ factory, hook, onChanged, onRun }) {
  const endpoint = "/factories/" + encodeURIComponent(factory.id);
  const [creating, create] = useState(() => factory.editable && hook ? { kind: "hook", preset: hook } : null);
  const [busy, setBusy] = useState("");
  const [options, setOptions] = useState({ sources: [], tools: [], targets: [] });
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!creating) return;
    let alive = true;
    request(endpoint + "/automation-options").then((result) => { if (alive) setOptions(result); })
      .catch((failure) => { if (alive) setError(failure.message); });
    return () => { alive = false; };
  }, [creating, endpoint, factory.revision]);

  async function saveHook(data, id) {
    return save({ ...data, id: id ?? slug(data.name), replace: Boolean(id) });
  }

  async function save(data, message) {
    setError("");
    setNotice("");
    if (!data) { setError(message); return; }
    if (!data.id) { setError("Use a name with letters or numbers."); return; }
    if (!data.replace && factory.automations?.some(({ id }) => id === data.id)) {
      setError("This automation already exists. Choose a new name or edit its source in Studio.");
      return;
    }
    setBusy("save");
    try {
      const { id, ...body } = data;
      await request(endpoint + "/automations/" + id, { ...body, revision: factory.revision }, "PUT");
      create(null);
      setNotice(data.hook ? "Hook saved." : data.webhookSource ? "Webhook automation saved." : "Schedule saved.");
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
      setNotice(rule.enabled ? "Automation paused." : "Automation enabled.");
      onChanged?.();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(""); }
  }

  async function updateTiming(event, rule) {
    event.preventDefault();
    const { cron, timezone } = Object.fromEntries(new FormData(event.currentTarget));
    if (!cron) { setError("Select at least one day."); return; }
    setBusy("save");
    setError("");
    try {
      await request(endpoint + "/automations/" + encodeURIComponent(rule.id), { revision: factory.revision, cron, timezone }, "PATCH");
      create(null);
      setNotice("Schedule timing updated.");
      onChanged?.();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(""); }
  }

  const edited = creating?.rule;
  const open = (kind, rule) => { create(creating?.kind === kind && creating?.rule?.id === rule?.id ? null : { kind, rule }); setError(""); };
  return <section className="panel configuration schedule-panel">
    <div className="section-heading"><div><h2>Automations</h2><p>Start workflows on schedules, tool polls, or run events.</p></div>
      {factory.editable && <div className="schedule-actions">
        <button className="secondary" onClick={() => open("schedule")}><Plus size={15}/>{creating?.kind === "schedule" ? "Close" : "New schedule"}</button>
        <button className="secondary" onClick={() => open("hook")}><Waypoints size={15}/>{creating?.kind === "hook" && !edited ? "Close" : "New hook"}</button>
        {factory.webhooks?.length > 0 && <button className="secondary" onClick={() => open("webhook")}><Plus size={15}/>New webhook automation</button>}
      </div>}
    </div>
    {creating?.kind === "schedule" && <ScheduleForm factory={factory} options={options} save={save} busy={Boolean(busy)}/>}
    {creating?.kind === "webhook" && <ScheduleForm key="webhook" factory={factory} options={options} save={save} busy={Boolean(busy)} webhook/>}
    {creating?.kind === "timing" && <form key={edited.id} className="schedule-form" onSubmit={(event) => updateTiming(event, edited)}>
      <h3 className="schedule-wide">{edited.name}</h3>
      <ScheduleFields schedule={edited.schedules[0]} timezone={edited.timezone}/>
      <div className="schedule-wide schedule-actions">
        <button className="secondary" type="button" onClick={() => create(null)}>Cancel</button>
        <button className="primary" disabled={Boolean(busy)}>Save timing</button>
      </div>
    </form>}
    {creating?.kind === "hook" && <HookForm key={edited?.id ?? "new"} factory={factory} targets={options.targets ?? []}
      rule={edited} preset={creating.preset} save={saveHook} busy={Boolean(busy)}/>}
    {factory.automations?.length > 0 ? <ul className="automation-list">{factory.automations.map((rule) => <li key={rule.id}>
      <div><strong>{rule.name}</strong><small>{rule.hooks?.length ? rule.hooks.map(({ event }) => lifecycleEvents[event]).join(" / ")
        : rule.source || rule.poll?.tool || rule.webhookTriggers?.map(({ source }) => source).join(" / ") || "Workflow"} · {rule.enabled ? rule.nextAt ? "Next " + date(rule.nextAt)
        : rule.hooks?.length ? rule.waitForCompletion ? "Required hook" : "Background hook" : "On demand" : "Paused"}</small>
        {rule.hooks?.length > 0 && <small>{rule.hooks.flatMap(({ filter }) => Object.entries(filter)
          .map(([field, value]) => field + " " + value)).join(" · ") || "All matching runs"} {" → "}{rule.targetFactory ? rule.targetFactory + " / " : ""}{rule.blueprintId}</small>}
        {rule.lastPoll && <small>{rule.lastPoll.status === "failed" ? rule.lastPoll.error : rule.lastPoll.status === "polling"
          ? "Polling…" : "Last poll started " + rule.lastPoll.created + " threads"}</small>}</div>
      <div className="schedule-actions">
        {factory.editable && rule.schedules?.length === 1 && !rule.id.includes("/") &&
          <button className="secondary" aria-pressed={edited?.id === rule.id} disabled={Boolean(busy)} onClick={() => open("timing", rule)}>Edit timing</button>}
        {factory.editable && isLifecycleOnly(rule) && rule.hooks.length === 1 && !rule.id.includes("/") &&
          <button className="secondary" aria-pressed={edited?.id === rule.id} disabled={Boolean(busy)} onClick={() => open("hook", rule)}>Edit hook</button>}
        {factory.editable && <button className="secondary" disabled={Boolean(busy)} onClick={() => toggle(rule)}>{rule.enabled ? "Pause" : "Enable"}</button>}
        {rule.enabled && !isLifecycleOnly(rule) && <button className="secondary" disabled={Boolean(busy)} onClick={() => run(rule.id)}><Play size={14}/> Run now</button>}
      </div>
    </li>)}</ul> : !creating && <p>No automations yet. {factory.editable ? "Add a hook, create a schedule, or upload an automation source file." : "Create an editable factory to add automations."}</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p className="error" role="alert"><CircleAlert size={16}/>{error}</p>}
  </section>;
}
