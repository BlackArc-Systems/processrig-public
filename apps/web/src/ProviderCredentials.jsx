import React, { useEffect, useState } from "react";
import { ArrowUpRight, Check, CircleAlert, KeyRound, Plus, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { request } from "./client";
import "./provider-credentials.css";

const credentialsPath = "/provider-credentials";
const connectionPath = id => credentialsPath + "/" + encodeURIComponent(id);
const accountDocs = [
  ["OpenAI API billing", "https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform"],
  ["Create a Claude API key", "https://platform.claude.com/settings/keys"],
  ["Claude account sign-in policy", "https://code.claude.com/docs/en/legal-and-compliance"],
  ["Gemini API keys", "https://aistudio.google.com/docs/get-started"],
];

function SecretField({ label = "API key", disabled }) {
  return <label>{label}<input name="apiKey" type="password" required disabled={disabled}
    autoComplete="new-password" autoCapitalize="off" spellCheck={false} maxLength={4096}/></label>;
}

function AddConnection({ templates, busy, onClose, onSubmit }) {
  const [template, setTemplate] = useState(templates[0]?.id ?? "");
  const [profileId, setProfileId] = useState(null);
  const entry = templates.find(item => item.id === template);

  return <form className="pc-form" onSubmit={event => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const apiKey = String(fields.get("apiKey")).trim();
    form.elements.apiKey.value = "";
    const defaultModel = String(fields.get("defaultModel") || "").trim();
    onSubmit({ id: String(fields.get("id")).trim(), template, label: String(fields.get("label")).trim() || entry.label, apiKey,
      ...(defaultModel ? { defaultModel } : {}) });
  }}>
    <div className="pc-fields">
      <label>Provider template<select value={template} onChange={event => setTemplate(event.target.value)} required disabled={busy}>
        {templates.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select></label>
      <label>Profile ID<input name="id" value={profileId ?? (template ? template.replace(/^builtin-/, "") + "-team" : "")} onChange={event => setProfileId(event.target.value)}
        pattern={"[a-z][a-z0-9\\-]{0,39}"} maxLength={40} required disabled={busy}/></label>
      <label>Display name<input name="label" placeholder={entry?.label} maxLength={80} disabled={busy}/></label>
      <label>Default model<input key={template} name="defaultModel" maxLength={240}
        defaultValue={entry?.defaultModel ?? ""} spellCheck={false} disabled={busy}/></label>
      <SecretField disabled={busy}/>
    </div>
    {entry?.type === "anthropic" && <p className="pc-message">
      <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer">Open Claude Console <ArrowUpRight size={14} aria-hidden="true"/></a>
      {" "}to sign in, create a developer API key, and paste it here.
    </p>}
    <div className="pc-actions">
      <button type="button" className="secondary" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="submit" className="primary" disabled={busy || !entry}><KeyRound size={15}/>{busy ? "Saving…" : "Save credential"}</button>
    </div>
  </form>;
}

function ConnectionAction({ id, action, busy, onClose, onUpdate, onRemove }) {
  if (action === "remove") return <div className="pc-form pc-confirm">
    <p>Remove <code>{id}</code> from ProcessRig? Workers using this profile may stop until they’re assigned a different one.</p>
    <div className="pc-actions">
      <button type="button" className="secondary" onClick={onClose} disabled={busy}>Cancel</button>
      <button type="button" className="secondary pc-danger" disabled={busy} onClick={onRemove}><Trash2 size={15}/>{busy ? "Removing…" : "Remove credential"}</button>
    </div>
  </div>;

  return <form className="pc-form pc-replace" onSubmit={event => {
    event.preventDefault();
    const input = event.currentTarget.elements.apiKey;
    const apiKey = input.value.trim();
    input.value = "";
    onUpdate({ apiKey });
  }}>
    <SecretField label="Replacement API key" disabled={busy}/>
    <div className="pc-actions">
      <button type="button" className="secondary" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="submit" className="primary" disabled={busy}><RefreshCw size={15}/>{busy ? "Saving…" : "Replace API key"}</button>
    </div>
  </form>;
}

export default function ProviderCredentials({ onChanged }) {
  const [data, setData] = useState(null);
  const [editor, edit] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [version, reload] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let stale = false;
    request(credentialsPath).then(result => {
      if (!stale) setData(result);
    }).catch(failure => {
      if (!stale) setError(failure.message);
    }).finally(() => {
      if (!stale) setLoading(false);
    });
    return () => { stale = true; };
  }, [version]);

  async function update(path, body, method, message) {
    setError("");
    setNotice("");
    if (body && !body.apiKey) {
      setError("Enter an API key.");
      return;
    }
    setBusy(true);
    try {
      await request(path, body, method);
      edit(null);
      setNotice(message);
      setLoading(true);
      reload(value => value + 1);
      onChanged?.();
    } catch (failure) {
      const detail = String(failure.message || "Credential update failed.");
      setError((body?.apiKey ? detail.replaceAll(body.apiKey, "[redacted]") : detail).slice(0, 500));
    } finally {
      setBusy(false);
    }
  }

  function select(value) {
    setError("");
    setNotice("");
    edit(value);
  }

  return <section className="pc-panel" aria-label="Provider credentials">
    <div className="pc-header">
      <span className="pc-mark"><KeyRound size={19} aria-hidden="true"/></span>
      <div><h2>Provider credentials</h2><p>Manage API keys for this ProcessRig instance.</p></div>
      {data?.templates.length > 0 && editor !== "create" && <button type="button" className="primary pc-add" disabled={busy || loading}
        onClick={() => select("create")}><Plus size={15}/> Add credential</button>}
    </div>
    {error && <p className="pc-error" role="alert"><CircleAlert size={16}/>{error}
      {!data && <button type="button" className="secondary" onClick={() => { setError(""); setLoading(true); reload(value => value + 1); }}>Retry</button>}
    </p>}
    {notice && <p className="pc-notice" role="status"><Check size={16}/>{notice}</p>}
    {loading && <p className="pc-message" role="status">Loading credential profiles…</p>}
    {editor === "create" && <AddConnection templates={data.templates} busy={busy} onClose={() => select(null)}
      onSubmit={body => update(credentialsPath, body, "POST", "Credential added.")}/>}
    {data?.connections.length > 0 ? <ul className="pc-connections">
      {data.connections.map(connection => <li key={connection.id}>
        <div className="pc-row">
          <span className="pc-connection-mark"><ShieldCheck size={17} aria-hidden="true"/></span>
          <div className="pc-label"><strong>{connection.label || connection.id}</strong><small><code>{connection.id}</code>{connection.type}</small></div>
          <small className={`pc-state${connection.configured ? " is-configured" : ""}`}>{connection.configured ? "Key configured" : "No key"}</small>
          <div className="pc-actions">
            <button type="button" className="secondary" aria-label={`Rotate key for ${connection.id}`} disabled={busy || loading}
              onClick={() => select({ id: connection.id, action: "rotate" })}><RefreshCw size={14}/> Rotate</button>
            <button type="button" className="secondary pc-danger" aria-label={`Remove credential for ${connection.id}`} disabled={busy || loading}
              onClick={() => select({ id: connection.id, action: "remove" })}><Trash2 size={14}/> Remove</button>
          </div>
        </div>
        {editor?.id === connection.id && <ConnectionAction key={editor.action} id={connection.id} action={editor.action} busy={busy} onClose={() => select(null)}
          onUpdate={body => update(connectionPath(connection.id), body, "PUT", "API key replaced.")}
          onRemove={() => update(connectionPath(connection.id), null, "DELETE", "Credential removed.")}/>}
      </li>)}
    </ul> : data && !loading && <p className="pc-message">No API credential profiles saved here.</p>}
    <details className="pc-accounts">
      <summary>Provider accounts and subscriptions</summary>
      <p>For Claude, use a Console developer API key. Claude subscription sign-in runs in Anthropic’s clients.</p>
      <p>For eligible ChatGPT plan inference, authorize with a supported OpenAI client and configure the resulting access token on the ProcessRig host.</p>
      <div>{accountDocs.map(([label, url]) => <a key={url} href={url} target="_blank" rel="noreferrer">{label}<ArrowUpRight size={14} aria-hidden="true"/></a>)}</div>
    </details>
  </section>;
}
