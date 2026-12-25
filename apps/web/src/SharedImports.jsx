import React, { useState } from "react";
import { ArrowUpRight, FileCode2, GitBranch, PackageOpen, Plus, RefreshCw } from "lucide-react";
import { isFactorySourcePath } from "../../../packages/ofs-loader/src/source-paths.mjs";
import { request } from "./client";
import "./operations-pages.css";
import "./shared-imports.css";

const sourceHref = path => "#/factory?view=source&file=" + encodeURIComponent(path);
const kindLabels = {
  workers: "Worker",
  runners: "Runner",
  scorers: "Scorer",
  automations: "Automation",
  blueprints: "Blueprint",
  settings: "Settings",
  skills: "Skill",
  routers: "Router",
};
const overridePaths = {
  workers: root => root + "/worker.md",
  runners: root => root + ".yaml",
  scorers: root => root + "/scorer.md",
  automations: root => root + "/automation.md",
};
const statusLabels = {
  selected: "Selected",
  materialized: "Active import",
  extended: "Extended locally",
  overridden: "Local override",
};

function overridePath(alias, component) {
  const format = overridePaths[component.kind];
  const path = format?.(`${component.kind}/@${alias}/${component.name}`);
  return path && isFactorySourcePath(path) ? path : null;
}

function ImportComponents({ source, editable }) {
  if (!source.components?.length) return <p>No components selected for this import.</p>;
  return <ul className="si-components">
    {source.components.map(component => {
      const override = overridePath(source.alias, component);
      return <li key={component.kind + ":" + component.id}>
        <div className="si-component-name">
          <strong>{component.name}</strong>
          <small>{kindLabels[component.kind] || component.kind} · <code>{source.alias}/{component.name}</code></small>
          {component.sourcePath && <small title="Path in shared source"><code>{component.sourcePath}</code></small>}
        </div>
        <span className={`ops-status${component.status === "materialized" ? " ops-passed" : ""}`}>{statusLabels[component.status] ?? component.status}</span>
        {override && (editable || component.status === "overridden") && <a className="secondary" href={sourceHref(override)}>
          <FileCode2 size={14}/>{component.status === "overridden" ? (editable ? "Edit override" : "Open override") : "Add local override"}
        </a>}
      </li>;
    })}
  </ul>;
}

function ImportCard({ source, editable }) {
  const path = "imports/" + source.alias + ".yaml";
  return <section className="panel ops-card" aria-label={`Import ${source.alias}`}>
    <div className="ops-heading">
      <div><h2>{source.alias}</h2><p><code>{source.source}</code></p></div>
      {source.declared !== false && <a className="secondary" href={sourceHref(path)}><FileCode2 size={15}/>{editable ? "Edit import" : "Open import"}</a>}
    </div>
    <dl className="ops-facts">
      <dt>Declared ref</dt><dd>{source.ref ? <code>{source.ref}</code> : "Default branch"}</dd>
      <dt>Resolved commit</dt><dd><code>{source.commit || "—"}</code></dd>
      <dt>Source directory</dt><dd><code>{source.path || "/"}</code></dd>
    </dl>
    <ImportComponents source={source} editable={editable}/>
  </section>;
}

function NewImport({ imports, onClose }) {
  const [alias, setAlias] = useState("");
  const [error, setError] = useState("");
  return <form className="ops-form ops-short-form si-form" onSubmit={event => {
    event.preventDefault();
    const trimmed = alias.trim();
    const path = "imports/" + trimmed + ".yaml";
    if (["warp", "team"].includes(trimmed) || trimmed.includes("/") || !isFactorySourcePath(path)) {
      setError("Use a unique, space-free import alias such as shared-team.");
      return;
    }
    if (imports.some(source => source.alias === trimmed)) {
      setError("An import already uses that alias.");
      return;
    }
    location.hash = sourceHref(path);
    onClose();
  }}>
    <label>Import alias<input autoFocus required value={alias} placeholder="shared-team" onChange={event => setAlias(event.target.value)}/></label>
    <div className="si-actions">
      <button className="secondary" type="button" onClick={onClose}>Cancel</button>
      <button className="primary" type="submit"><ArrowUpRight size={15}/> Create import file</button>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
  </form>;
}

export default function SharedImports({ factory, onChanged }) {
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const imports = factory.imports ?? [];
  async function refreshRefs() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const endpoint = "/factories/" + encodeURIComponent(factory.id) + "/source";
      const { files, revision } = await request(endpoint);
      const saved = await request(endpoint, { files, revision }, "PUT");
      setNotice(saved.revision === revision ? "Imports already use the current refs." : "Updated import commits and activated a new factory revision.");
      onChanged?.();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }
  return <div className="ops-stack">
    <section className="panel ops-card">
      <div className="ops-heading">
        <div><h2>Shared imports</h2><p>Reuse components from registered Git sources.</p></div>
        {factory.editable && !adding && <div className="si-actions">
          {imports.length > 0 && <button className="secondary" type="button" onClick={refreshRefs} disabled={busy}><RefreshCw size={15}/>{busy ? "Resolving…" : "Refresh refs"}</button>}
          <button className="primary" type="button" onClick={() => setAdding(true)} disabled={busy}><Plus size={15}/> Add import</button>
        </div>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {adding && <NewImport imports={imports} onClose={() => setAdding(false)}/>}
      {!imports.length && <div className="ops-empty"><PackageOpen size={22}/>
        <div><strong>No shared components imported</strong>
          <p>{factory.editable ? <>Add a YAML definition at <code>imports/&lt;alias&gt;.yaml</code>. Register the repository on the host with <code>BSF_OFS_SHARED_SOURCES</code>.</> : "Create or import an editable factory to add shared components."}</p>
        </div>
      </div>}
      {!!imports.length && <div className="si-summary"><GitBranch size={17}/>{imports.length} {imports.length === 1 ? "source" : "sources"} resolved</div>}
    </section>
    {imports.map(source => <ImportCard key={source.alias} source={source} editable={factory.editable}/>)}
  </div>;
}
