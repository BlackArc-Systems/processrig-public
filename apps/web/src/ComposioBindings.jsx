import React, { useEffect, useState } from "react";
import { ArrowUpRight, Cable, Check, CircleAlert, Plus, RefreshCw } from "lucide-react";
import { isSeq, parseDocument } from "yaml";
import { request } from "./client";
import "./composio-bindings.css";

const settings = "#/settings?view=composio";

export default function ComposioBindings({ factory, onChanged }) {
  const [info, setInfo] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [revision, refresh] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [link, setLink] = useState(null);
  const [busy, setBusy] = useState(null);
  const [account, setAccount] = useState("");
  const path = "/factories/" + encodeURIComponent(factory.id);

  useEffect(() => {
    let stale = false;
    request(path + "/connections").then(value => {
      if (!stale) { setInfo(value); setLoadError(""); }
    }).catch(failure => {
      if (!stale) setLoadError(failure.message);
    });
    return () => { stale = true; };
  }, [path, factory.revision, revision]);

  function loadAccounts() {
    setInfo(null);
    setLoadError("");
    refresh(value => value + 1);
  }

  async function createLink(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    setBusy("link");
    try {
      const body = Object.fromEntries(new FormData(event.currentTarget));
      const result = await request(path + "/auth-link", body);
      const url = new URL(result.url);
      if (url.protocol !== "https:" || url.username || url.password) throw new Error("Composio returned an invalid link.");
      setLink(result);
      setAccount(result.connectedAccountId);
    } catch (failure) {
      setError(failure.message);
    } finally { setBusy(null); }
  }

  async function saveBinding(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    setBusy("binding");
    try {
      const binding = Object.fromEntries(new FormData(event.currentTarget));
      const source = await request(path + "/source");
      const manifest = parseDocument(source.files["factory.yaml"]);
      if (manifest.errors.length) throw new Error("Fix factory.yaml before adding a binding.");
      const key = ["x-blackarc", "composio"];
      const list = manifest.getIn(key, true);
      if (list && !isSeq(list)) throw new Error("The manifest composio key must be a list.");
      if (list?.items.some((_, index) => manifest.getIn([...key, index, "slug"]) === binding.slug)) {
        throw new Error("That tool is already bound in this factory.");
      }
      if (list) manifest.addIn(key, binding);
      else manifest.setIn(key, [binding]);
      await request(path + "/source", { revision: source.revision, files: { ...source.files, "factory.yaml": manifest.toString() } }, "PUT");
      setNotice("Composio binding saved.");
      onChanged?.();
      refresh(value => value + 1);
    } catch (failure) {
      setError(failure.status === 409 ? "Factory source changed while saving. Review the latest bindings and try again." : failure.message);
      if (failure.status === 409) onChanged?.();
    } finally { setBusy(null); }
  }

  return <section className="panel configuration cb-panel" aria-label="Composio bindings">
    <div className="section-heading">
      <h2><Cable size={17} aria-hidden="true"/> Composio bindings</h2>
      <button type="button" className="secondary" onClick={loadAccounts} disabled={Boolean(busy) || (!info && !loadError)}><RefreshCw size={14}/> Refresh accounts</button>
    </div>
    {loadError && <p className="cb-error" role="alert"><CircleAlert size={15}/>{loadError}</p>}
    {!info && !loadError && <p role="status">Loading Composio accounts…</p>}
    {info && !info.configured && <p>Connect this instance in <a href={settings}>Settings → Composio<ArrowUpRight size={14}/></a>.</p>}
    {(factory.composio ?? []).length > 0 && <div className="cb-subsection">
      <h3>Bound tools</h3>
      <ul>{factory.composio.map(({ slug, connectedAccountId }) => <li key={slug}><code>{slug}</code><small>{connectedAccountId}</small></li>)}</ul>
    </div>}
    {info?.configured && <>
      {info.accounts?.length > 0 ? <div className="cb-subsection">
        <h3>Connected accounts</h3>
        <ul>{info.accounts.map(item => <li key={item.id}>
          <div><strong>{item.alias || item.toolkit}</strong><small>{item.id}</small></div><span>{item.status}</span>
          {factory.editable && <button type="button" className="secondary" onClick={() => setAccount(item.id)}>Use account</button>}
        </li>)}</ul>
      </div> : <p>No accounts are bound in this factory.</p>}
      <details className="cb-authorize">
        <summary>Authorize a new account</summary>
        <form className="cb-form" onSubmit={createLink}>
          <label>Auth configuration ID<input name="authConfigId" required placeholder="ac_…" pattern={"ac_[a-zA-Z0-9_\\-]{2,128}"}/></label>
          <label>User ID<input name="userId" required maxLength={128} placeholder="operator"/></label>
          <button type="submit" className="secondary" disabled={Boolean(busy)}>{busy === "link" ? "Creating…" : "Create connection link"}</button>
        </form>
        {link && <p><a className="secondary" href={link.url} target="_blank" rel="noreferrer">Authorize in Composio<ArrowUpRight size={14}/></a> <code>{link.connectedAccountId}</code></p>}
      </details>
      {factory.editable && info.tools.length > 0 && <form className="cb-form" onSubmit={saveBinding}>
        <label>Read-only tool<select name="slug" required defaultValue="">
          <option value="" disabled>Select a tool</option>
          {info.tools.map(tool => <option key={tool} value={tool}>{tool}</option>)}
        </select></label>
        <label>Connected account ID<input name="connectedAccountId" value={account} onChange={event => setAccount(event.target.value)} required
          placeholder="ca_…" pattern={"ca_[a-zA-Z0-9_\\-]{2,128}"}/></label>
        <button className="primary" type="submit" disabled={Boolean(busy)}><Plus size={14}/>{busy === "binding" ? "Saving…" : "Save binding"}</button>
      </form>}
      {!factory.editable && <p>Create or import an editable factory to add tool bindings.</p>}
    </>}
    {error && <p className="cb-error" role="alert"><CircleAlert size={15}/>{error}</p>}
    {notice && <p className="cb-notice" role="status"><Check size={15}/>{notice}</p>}
  </section>;
}
