import React, { useEffect, useState } from "react";
import { Check, CircleAlert, GitBranch, Github, KeyRound, Plug, RefreshCw, Trash2 } from "lucide-react";
import { request } from "./client";
import "./provider-credentials.css";
import "./integration-settings.css";

const endpoint = "/integration-settings";
const credentialStatus = { managed: "Stored key", environment: "Server environment" };

function CredentialControls({ status, secretName, field, busy, onSave, onRemove }) {
  const [editing, edit] = useState(null);
  return <>
    <div className="pc-row">
      <span className="pc-connection-mark"><KeyRound size={16} aria-hidden="true"/></span>
      <div className="pc-label"><strong>{secretName}</strong></div>
      <small className={`pc-state${status.credential ? " is-configured" : ""}`}>{credentialStatus[status.credential] ?? "No key"}</small>
      <div className="pc-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => edit("key")}>
          <KeyRound size={14}/>{status.credential ? "Replace key" : "Add key"}
        </button>
        {status.credential === "managed" && <button type="button" className="secondary pc-danger" disabled={busy} onClick={() => edit("remove")}>
          <Trash2 size={14}/>Remove key
        </button>}
      </div>
    </div>
    {editing === "key" && <form className="pc-form pc-replace" onSubmit={async (event) => {
      event.preventDefault();
      const input = event.currentTarget.elements.credential;
      const value = input.value.trim();
      input.value = "";
      if (await onSave({ [field]: value })) edit(null);
    }}>
      <label>{secretName}<input type="password" name="credential" autoComplete="off" spellCheck={false} required maxLength={4096} disabled={busy}/></label>
      <div className="pc-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => edit(null)}>Cancel</button>
        <button type="submit" className="primary" disabled={busy}><KeyRound size={15}/>{busy ? "Saving…" : "Save key"}</button>
      </div>
    </form>}
    {editing === "remove" && <div className="pc-form pc-confirm">
      <p>Remove the stored key? The server uses an environment credential if one is configured.</p>
      <div className="pc-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => edit(null)}>Cancel</button>
        <button type="button" className="secondary pc-danger" disabled={busy}
          onClick={async () => { if (await onRemove()) edit(null); }}><Trash2 size={14}/>Remove key</button>
      </div>
    </div>}
  </>;
}

function DestinationSettings({ github, busy, onSave }) {
  const [editing, edit] = useState(false);
  const destinations = new Map(github.destinations.map((item) => [item.projectId, item]));
  return <div className="integration-destinations">
    <div className="pc-row">
      <span className="pc-connection-mark"><GitBranch size={17} aria-hidden="true"/></span>
      <div className="pc-label"><strong>Pull request destinations</strong><small>{github.configured ? "Delivery enabled" : "A key and repository mapping enable delivery"}</small></div>
      {github.projects.length > 0 && <div className="pc-actions">
        <button type="button" className="secondary" disabled={busy || editing} onClick={() => edit(true)}>Edit destinations</button>
        {github.managedMappings && <button type="button" className="secondary" disabled={busy || editing}
          onClick={() => onSave({ destinations: null }, "Environment destinations restored.")}>
          <RefreshCw size={14}/>Use environment
        </button>}
      </div>}
    </div>
    {editing ? <form className="pc-form integration-mappings" onSubmit={async (event) => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const mappings = Object.fromEntries(github.projects.flatMap(({ id }) => {
        const repo = String(values.get(`repo-${id}`) ?? "").trim();
        const base = String(values.get(`base-${id}`) ?? "").trim() || "main";
        return repo ? [[id, { repo, base }]] : [];
      }));
      if (await onSave({ destinations: mappings }, "GitHub destinations saved.")) edit(false);
    }}>
      {github.projects.map(({ id, name }) => <fieldset className="integration-mapping" key={id}>
        <legend>{name}{name !== id && <code>{id}</code>}</legend>
        <label>GitHub repository<input name={`repo-${id}`} defaultValue={destinations.get(id)?.repo} placeholder="owner/repository"
          maxLength={140} spellCheck={false} disabled={busy}/></label>
        <label>Base branch<input name={`base-${id}`} defaultValue={destinations.get(id)?.base} placeholder="main"
          maxLength={128} spellCheck={false} disabled={busy}/></label>
      </fieldset>)}
      <div className="pc-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => edit(false)}>Cancel</button>
        <button type="submit" className="primary" disabled={busy}><Check size={15}/>{busy ? "Saving…" : "Save destinations"}</button>
      </div>
    </form> : github.destinations.length ? <ul className="integration-mapping-list">
      {github.destinations.map(({ projectId, repo, base }) => <li key={projectId}><strong>{projectId}</strong><code>{repo}</code><small>{base}</small></li>)}
    </ul> : <p className="pc-message">{github.projects.length ? "No GitHub destinations configured." : <>Register projects in <code>BSF_PROJECTS</code> to map their pull request destinations.</>}</p>}
  </div>;
}

function JiraSettings({ jira, busy, save }) {
  const [editing, edit] = useState(false);
  return <section className="pc-panel" aria-label="Jira settings">
    <div className="pc-header"><span className="pc-mark"><Plug size={19} aria-hidden="true"/></span><div>
      <h2>Jira Cloud</h2><p>Make matching Jira issues available as a read-only automation feed.</p>
    </div></div>
    <div className="pc-row">
      <span className="pc-connection-mark"><KeyRound size={16}/></span>
      <div className="pc-label"><strong>{jira.site || "Jira intake"}</strong>
        {jira.configured && <small>{jira.id}{jira.matched !== undefined && ` · ${jira.matched} matched when tested`}</small>}</div>
      <small className={`pc-state${jira.configured ? " is-configured" : ""}`}>{jira.configured ? "Connected" : "Not connected"}</small>
      <div className="pc-actions"><button className="secondary" disabled={busy} onClick={() => edit(true)}>
        {jira.configured ? "Edit connection" : "Connect Jira"}
      </button></div>
    </div>
    {editing && <form className="pc-form pc-replace" onSubmit={async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const body = Object.fromEntries(new FormData(form));
      form.elements.token.value = "";
      if (await save("jira", body, "PUT", "Jira search verified and connection saved.")) edit(false);
    }}>
      <label>Jira site<input type="url" name="site" required defaultValue={jira.site} placeholder="https://team.atlassian.net"/></label>
      <label>Account email<input type="email" name="email" required={!jira.managed} placeholder={jira.managed ? "Keep stored email" : undefined}/></label>
      <label>API token<input type="password" name="token" required={!jira.managed} autoComplete="off" maxLength={4096}
        placeholder={jira.managed ? "Keep stored token" : undefined}/></label>
      <label>Issue filter (JQL)<textarea name="jql" required maxLength={4000} rows={3}
        defaultValue={jira.jql || "labels = factory AND statusCategory != Done ORDER BY created ASC"}/></label>
      <div className="pc-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => edit(false)}>Cancel</button>
        <button type="submit" className="primary" disabled={busy}>{busy ? "Testing…" : "Test and save"}</button>
      </div>
    </form>}
  </section>;
}

export default function IntegrationSettings({ kind, onChanged }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [attempt, retry] = useState(0);

  useEffect(() => {
    let stale = false;
    request(endpoint).then((result) => { if (!stale) setData(result); })
      .catch((failure) => { if (!stale) setError(failure.message); });
    return () => { stale = true; };
  }, [attempt]);

  async function save(service, body, method, message) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setData(await request(`${endpoint}/${service}`, body, method));
      setNotice(message);
      onChanged?.();
      return true;
    } catch (failure) {
      const secret = body?.apiKey || body?.token;
      const detail = String(failure.message || "Could not update the connection.");
      setError((secret ? detail.replaceAll(secret, "[redacted]") : detail).slice(0, 500));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!data) return <section className="pc-panel" aria-label="Integration settings">
    {error ? <p className="pc-error" role="alert"><CircleAlert size={16}/>{error}
      <button className="secondary" onClick={() => { setError(""); retry((value) => value + 1); }}>Retry</button>
    </p> : <p className="pc-message" role="status">Loading integration settings…</p>}
  </section>;
  return <div className="integration-settings">
    {error && <p className="pc-error" role="alert"><CircleAlert size={16}/>{error}</p>}
    {notice && <p className="pc-notice" role="status"><Check size={16}/>{notice}</p>}
    {kind === "jira" && <JiraSettings jira={data.jira} busy={busy} save={save}/>}
    {(!kind || kind === "composio") && <section className="pc-panel" aria-label="Composio settings">
      <div className="pc-header"><span className="pc-mark"><Plug size={19} aria-hidden="true"/></span><div>
        <h2>Composio</h2><p>Supply a project API key for the account and tool bindings configured in each factory.</p>
      </div></div>
      <CredentialControls status={data.composio} secretName="Composio API key" field="apiKey" busy={busy}
        onSave={(body) => save("composio", body, "PUT", "Composio API key saved.")}
        onRemove={() => save("composio", null, "DELETE", "Stored Composio key removed.")}/>
    </section>}
    {(!kind || kind === "github") && <section className="pc-panel" aria-label="GitHub settings">
      <div className="pc-header"><span className="pc-mark"><Github size={19} aria-hidden="true"/></span><div>
        <h2>GitHub</h2><p>Set the token and project destinations used to publish draft pull requests.</p>
      </div></div>
      <CredentialControls status={data.github} secretName="GitHub access token" field="token" busy={busy}
        onSave={(body) => save("github", body, "PUT", "GitHub access token saved.")}
        onRemove={() => save("github", { token: null }, "PUT", "Stored GitHub token removed.")}/>
      <DestinationSettings github={data.github} busy={busy}
        onSave={(body, message) => save("github", body, "PUT", message)}/>
    </section>}
  </div>;
}
