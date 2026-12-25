import React, { useEffect, useState } from "react";
import { Cable, Save } from "lucide-react";
import { request } from "./client";

export default function McpConnections({ factory, onChanged }) {
  const endpoint = "/factories/" + encodeURIComponent(factory.id) + "/mcp";
  const [profiles, setProfiles] = useState(null);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    request(endpoint).then((result) => {
      if (!alive) return;
      setProfiles(result.profiles);
      setDraft(result.bindings ?? {});
    }).catch((failure) => { if (alive) setError(failure.message); });
    return () => { alive = false; };
  }, [endpoint, factory.revision]);

  async function save() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await request(endpoint, { bindings: draft, revision: factory.revision }, "PUT");
      setMessage("MCP tools saved.");
      onChanged?.();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  function toggle(profile, name, enabled) {
    setDraft((prior) => {
      const tools = new Set(prior[profile] ?? []);
      if (enabled) tools.add(name);
      else tools.delete(name);
      return { ...prior, [profile]: [...tools] };
    });
  }

  return <section className="panel configuration schedule-panel">
    <div className="section-heading">
      <div><h2><Cable size={17}/> MCP connections</h2><p>Bind approved tools from servers configured on the host.</p></div>
      {factory.editable && profiles?.length > 0 && draft && <button className="primary" disabled={busy} onClick={save}><Save size={15}/> Save bindings</button>}
    </div>
    {profiles?.length === 0 && <p>Register a Streamable HTTP server in <code>BSF_MCP_SERVERS</code> to make its tools available here.</p>}
    {profiles?.map((profile) => <details className="mcp-profile" key={profile.id}>
      <summary><strong>{profile.id}</strong> <small>{draft?.[profile.id]?.length ?? 0} bound</small></summary>
      <div className="mcp-tool-list">{profile.tools.map((tool) => <label key={tool}>
        <input type="checkbox" disabled={!factory.editable || busy} checked={draft?.[profile.id]?.includes(tool) ?? false}
          onChange={(event) => toggle(profile.id, tool, event.target.checked)}/>
        <code>{tool}</code>{profile.writeTools.includes(tool) && <small>Writes allowed</small>}
      </label>)}</div>
    </details>)}
    {message && <p role="status">{message}</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
