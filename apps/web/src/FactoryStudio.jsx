import React, { useEffect, useRef, useState } from "react";
import {
  ArrowRight, Box, Check, ChevronRight, FileCode2, FilePlus2, FolderOpen, Plus, Save, Upload, Workflow, X,
} from "lucide-react";
import { isSeq, parseDocument } from "yaml";
import { isFactorySourcePath } from "../../../packages/ofs-loader/src/source-paths.mjs";
import { request } from "./client";
import BlueprintEditor from "./BlueprintEditor";
import "./factory-studio.css";

const starters = [
  ["software", "Software", "Design, build, and document software changes"],
  ["coding-workflow", "Coding workflow", "Brainstorm, build, deepen, specify, implement, and review with approval gates"],
  ["quoting", "Quoting", "Collect requirements and prepare quotes"],
  ["service-intake", "Service intake", "Triage a request and approve a service handoff"],
  ["finance", "Finance", "Research and review financial operations"],
  ["engineering", "Engineering", "Investigate and document technical work"],
  ["v-model", "V-model", "Pair development stages with verification and validation"],
  ["aldc", "Agentic development lifecycle", "Plan, build, review, and learn across agents"],
  ["general", "General", "Start with a flexible team"],
];

const fileGroups = [
  ["Manifest", file => file === "factory.yaml"],
  ["Shared imports", file => file.startsWith("imports/")],
  ["Shared overrides", file => isOverridePath(file)],
  ["Workers", file => file.startsWith("workers/") && !isOverridePath(file)],
  ["Skills", file => file.startsWith("skills/")],
  ["Automations", file => file.startsWith("automations/") && !isOverridePath(file)],
  ["Stage prompts", file => file.startsWith("stages/")],
  ["Runners", file => file.startsWith("runners/") && !isOverridePath(file)],
  ["Routers", file => file.startsWith("routers/") && !isOverridePath(file)],
  ["Webhooks", file => file.startsWith("webhooks/")],
  ["Scorers", file => file.startsWith("scorers/") && !isOverridePath(file)],
  ["Benchmarks", file => file.startsWith("benchmarks/")],
];

const sourcePath = id => "/factories/" + encodeURIComponent(id) + "/source";
const toId = name => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 40);
const isOverridePath = path => /^(?:workers|runners|scorers|automations|routers)\/@/.test(path);
const editableFile = path => path !== "factory.yaml" && isFactorySourcePath(path);

function normalizeSource(source) {
  return { ...source, baseline: source.files };
}

function hasChanges(source) {
  return source && Object.entries(source.files).some(([path, content]) => source.baseline[path] !== content);
}

function sourceLabel(path) {
  const parts = path.split("/");
  if (isOverridePath(path)) return parts[1] + " / " + (parts[2]?.replace(/\.ya?ml$/, "") || "");
  if (/^workers\/[^/]+\/(?:skills|tools)\//.test(path)) return parts[1] + " / " + (parts.at(-1) === "SKILL.md" ? parts.at(-2) : parts.at(-1));
  if (/\/(?:worker|automation|scorer|SKILL)\.md$/.test(path)) return parts.at(-2);
  return parts.at(-1);
}

function starterFile(path) {
  if (isOverridePath(path)) return path.endsWith(".md") ? "---\n{}\n---\n" : "{}\n";
  if (path.startsWith("imports/")) return "source: github.com:owner/shared-components\n# Append @<ref> to pin the source.\n# Select components by kind, for example:\n# workers:\n#   include: [reviewer]\n";
  const label = sourceLabel(path);
  if (/^workers\/[^/]+\/worker\.md$/.test(path)) return `---\nworkerRole: custom\nx-blackarc:\n  displayName: ${JSON.stringify(label)}\n---\n\nDescribe the worker's responsibilities, deliverables, and verification steps.\n`;
  if (/^workers\/[^/]+\/tools\//.test(path)) return "Describe when this worker should use this tool and what evidence it should collect.\n";
  if (path.startsWith("automations/")) return `---\ntriggers:\n  - provider: webhook\n    event: received\nx-blackarc:\n  enabled: true\n  blueprintId: coding-workflow\n---\n\nUse the automation event context to start the workflow.\n`;
  if (path.startsWith("skills/") || /\/skills\//.test(path)) return `---\nname: ${JSON.stringify(path.split("/").at(-2))}\ndescription: Instructions for this skill.\n---\n\nDescribe when to use this skill and how to verify the result.\n`;
  if (path.startsWith("runners/")) return "description: Linux verification\ninstanceShape:\n  vcpus: 2\n  memoryGb: 2\nplatform:\n  os: linux\n  arch: x86_64\n  linux:\n    dockerImage: node:22-bookworm\n";
  if (path.startsWith("webhooks/")) return "authMode: token\nsecretName: FACTORY_WEBHOOK_SECRET\nenabled: false\n";
  if (path.startsWith("scorers/")) return `---\nname: ${JSON.stringify(label)}\nscopeMode: task\nlabels:\n  - { value: pass, score: 1 }\n  - { value: fail, score: 0 }\npassingScore: 1\nsamplingRate: 0\n---\n\nGrade the thread against its acceptance criteria and observed evidence.\n`;
  if (/^benchmarks\/[^/]+\/tasks\//.test(path)) return "title: Example task\nprompt: Describe work for the trial.\nsuccessCriteria: Describe how to verify the trial.\n";
  if (path.startsWith("benchmarks/")) return "name: Example suite\nscopeMode: task\nconfigurations:\n  - name: baseline\n    workers: []\ntasks: []\n";
  return "Describe the work this stage must complete and what evidence it should produce.\n";
}

function CreateFactory({ onCreate, onClose, busy, codingTemplateConfigured }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState(null);
  const [starter, setStarter] = useState("software");

  return <form className="fs-create" onSubmit={event => {
    event.preventDefault();
    onCreate({ name: name.trim(), id: slug ?? toId(name), template: starter });
  }}>
    <div className="fs-section-head">
      <h3>Create a factory</h3>
      <button type="button" className="fs-icon" onClick={onClose} aria-label="Close factory setup" disabled={busy}><X size={16}/></button>
    </div>
    <div className="fs-field-row">
      <label>Factory name<input value={name} onChange={event => setName(event.target.value)} autoFocus required maxLength={120} placeholder="Revenue operations"/></label>
      <label>Factory ID<input value={slug ?? toId(name)} onChange={event => setSlug(event.target.value)} required pattern={"[a-z][a-z0-9\\-]{0,39}"} maxLength={40} placeholder="revenue-operations"/></label>
    </div>
    <fieldset>
      <legend>Starter template</legend>
      <div className="fs-starters">{starters.filter(([id]) => id !== "coding-workflow" || codingTemplateConfigured).map(([id, label, summary]) =>
        <label className="fs-starter" key={id}><input type="radio" name="template" value={id} checked={id === starter} onChange={() => setStarter(id)}/>
          <span><strong>{label}</strong><small>{summary}</small></span>
        </label>)}</div>
    </fieldset>
    <button type="submit" className="primary fs-action" disabled={busy}><Plus size={16}/>{busy ? "Creating…" : "Create factory"}</button>
  </form>;
}

function ImportFactory({ onImport, onClose, busy }) {
  const [entries, setEntries] = useState([]);
  const [slug, setSlug] = useState("");
  const [mode, setMode] = useState("folder");
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);

  function prepare(selection) {
    setError("");
    const files = Array.from(selection).filter(file => mode === "folder" || /\.(?:ya?ml|md|markdown)$/i.test(file.name));
    const candidates = files.map(file => ({
      file,
      destination: mode === "folder"
        ? file.webkitRelativePath.split("/").slice(1).join("/")
        : /\.ya?ml$/i.test(file.name) ? "factory.yaml" : pathForMarkdown(file, "worker"),
    })).filter(({ destination }) => isFactorySourcePath(destination));
    setEntries(candidates);
    if (!candidates.some(item => item.destination === "factory.yaml")) {
      setError("Select the folder containing factory.yaml at its root, or choose the YAML and worker files individually.");
    } else if (!slug) {
      const base = mode === "folder" ? files[0]?.webkitRelativePath.split("/")[0] : "imported-factory";
      setSlug(toId(base || "imported-factory"));
    }
  }

  async function submit(event) {
    event.preventDefault();
    setError("");
    const names = new Set(entries.map(item => item.destination.trim()));
    if (!names.has("factory.yaml")) return setError("Include factory.yaml to import this factory.");
    if (entries.length !== names.size) return setError("Each uploaded file needs a different destination path.");
    if ([...names].some(path => !isFactorySourcePath(path))) return setError("Use factory.yaml or a supported factory resource path.");
    if (entries.length > 120 || entries.some(({ file }) => file.size > 40_000)) return setError("Upload up to 120 files of 40,000 bytes each.");
    setReading(true);
    try {
      const values = await Promise.all(entries.map(async ({ file, destination }) => {
        const path = destination.trim();
        const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
        return [path, mode === "files" && path !== "factory.yaml" ? importContents(path, text) : text];
      }));
      const files = Object.fromEntries(values);
      if (new TextEncoder().encode(JSON.stringify(files)).byteLength > 512_000) {
        setError("The factory source exceeds the 512 KB limit.");
        return;
      }
      await onImport({ id: slug.trim(), files });
    } catch {
      setError("The upload must contain valid UTF-8 text files.");
    } finally { setReading(false); }
  }

  const disabled = busy || reading;
  return <form className="fs-create fs-factory-import" onSubmit={submit}>
    <div className="fs-section-head">
      <h3>Import an Open Factory Spec</h3>
      <button type="button" className="fs-icon" onClick={onClose} aria-label="Close factory import" disabled={disabled}><X size={16}/></button>
    </div>
    <div className="fs-field-row">
      <label>Upload method<select value={mode} disabled={disabled} onChange={event => {
        setMode(event.target.value);
        setError("");
        setEntries([]);
      }}><option value="folder">Factory folder</option><option value="files">Individual files</option></select></label>
      <label>Factory ID<input value={slug} disabled={disabled} onChange={event => setSlug(event.target.value)} required
        pattern={"[a-z][a-z0-9\\-]{0,39}"} maxLength={40} placeholder="customer-quoting"/></label>
    </div>
    <label>{mode === "folder" ? "Choose factory folder" : "Choose factory YAML and Markdown files"}
      {mode === "folder"
        ? <input key="folder" type="file" webkitdirectory="" multiple disabled={disabled} onChange={event => prepare(event.target.files)}/>
        : <input key="files" type="file" multiple accept=".yaml,.yml,.md,.markdown" disabled={disabled} onChange={event => prepare(event.target.files)}/>}
    </label>
    <p>Include <code>factory.yaml</code> and its worker profiles. Keep any supporting resources in their factory directories.</p>
    {entries.length > 0 && <div className="fs-import-review">
      {entries.map(({ file, destination }, index) => <label key={index}>
        {file.name}<input aria-label={`Destination for ${file.name} (${index + 1})`} value={destination} disabled={disabled}
          onChange={event => setEntries(items => items.map((item, i) => i === index ? { ...item, destination: event.target.value } : item))}/>
      </label>)}
    </div>}
    {error && <p className="fs-error" role="alert">{error}</p>}
    <button type="submit" className="primary fs-action" disabled={disabled || !entries.length}><Upload size={15}/>{disabled ? "Importing…" : "Import and validate"}</button>
  </form>;
}

function FileList({ files, baseline, current, onPick }) {
  const fileButton = (path, label = sourceLabel(path)) =>
    <button type="button" key={path} className="fs-file" title={path} aria-pressed={current === path} onClick={() => onPick(path)}>
      <FileCode2 size={15}/><span>{label}</span>
      {files[path] !== baseline[path] && <span className="fs-unsaved-dot" aria-label="Unsaved"/>}
    </button>;
  function workerFolders(paths) {
    const workers = [...new Set(paths.map(path => path.split("/")[1]))];
    return workers.map((worker) => {
      const prefix = "workers/" + worker + "/";
      const owned = paths.filter(path => path.startsWith(prefix));
      return <details className="fs-worker-folder" key={worker} open>
        <summary><FolderOpen size={15}/>{worker}/</summary>
        {owned.includes(prefix + "worker.md") && fileButton(prefix + "worker.md", "worker.md")}
        {["skills", "tools"].map((folder) => {
          const children = owned.filter(path => path.startsWith(prefix + folder + "/"));
          return children.length > 0 && <details key={folder} className="fs-worker-folder" open>
            <summary><FolderOpen size={14}/>{folder}/</summary>
            {children.map(path => fileButton(path, path.slice(prefix.length + folder.length + 1)))}
          </details>;
        })}
      </details>;
    });
  }
  return <div className="fs-file-list">
    <div className="fs-file-list-title"><h3>Source files</h3></div>
    {fileGroups.map(([label, includes]) => {
      const paths = Object.keys(files).filter(includes).sort();
      return paths.length === 0 ? null : <div key={label} className="fs-file-group">
        <h4>{label}</h4>
        {label === "Workers" ? workerFolders(paths) : paths.map(path => fileButton(path))}
      </div>;
    })}
  </div>;
}

const importKinds = [
  ["worker", "Worker"], ["skill", "Factory skill"], ["worker-skill", "Worker skill"], ["worker-tool", "Worker tool"],
  ["automation", "Automation"], ["stage", "Stage prompt"], ["runner", "Runner"], ["webhook", "Webhook"], ["scorer", "Scorer"],
  ["benchmark-suite", "Benchmark suite"], ["benchmark-task", "Benchmark task"], ["import", "Shared import"],
];
const workerToolIds = ["list_files", "read_file", "read_diff", "write_file", "delete_file", "verify"];

function pathForMarkdown(file, kind, worker = "worker", tool = "verify") {
  const name = toId(file.name.replace(/\.(?:md|markdown|ya?ml)$/i, "")) || kind;
  if (kind === "worker") return `workers/${name}/worker.md`;
  if (kind === "skill") return `skills/${name}/SKILL.md`;
  if (kind === "worker-skill") return `workers/${worker}/skills/${name}/SKILL.md`;
  if (kind === "worker-tool") return `workers/${worker}/tools/${tool}.md`;
  if (kind === "import") return `imports/${name}.yaml`;
  if (kind === "automation") return `automations/${name}/automation.md`;
  if (kind === "runner") return `runners/${name}.yaml`;
  if (kind === "webhook") return `webhooks/${name}.yaml`;
  if (kind === "scorer") return `scorers/${name}/scorer.md`;
  if (kind === "benchmark-suite") return `benchmarks/${name}/suite.yaml`;
  if (kind === "benchmark-task") return `benchmarks/suite/tasks/${name}.yaml`;
  return `stages/${name}.md`;
}

function importContents(path, markdown) {
  if (isOverridePath(path) && path.endsWith(".md") && !/^---[ \t]*\r?\n/.test(markdown)) return "---\n{}\n---\n\n" + markdown;
  if (/^---[ \t]*\r?\n/.test(markdown) || !/^(?:workers\/[^/]+\/worker\.md|automations\/[^/]+\/automation\.md|scorers\/[^/]+\/scorer\.md)$/.test(path)) return markdown;
  const starter = starterFile(path);
  return starter.slice(0, starter.indexOf("\n---", 4) + 4) + "\n\n" + markdown;
}

function SourceDialog({ title, close, busy, children }) {
  const dialog = useRef(null);
  useEffect(() => { dialog.current.showModal(); }, []);
  return <dialog className="fs-source-dialog" ref={dialog} aria-label={title}
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className="fs-section-head">
      <h2>{title}</h2>
      <button type="button" className="fs-icon" aria-label="Close upload" onClick={close} disabled={busy}><X size={18}/></button>
    </div>
    {children}
  </dialog>;
}

function UploadWorkerFolder({ files, onAdd, onClose }) {
  const [workerId, setWorkerId] = useState("");
  const [items, setItems] = useState([]);
  const [skipped, setSkipped] = useState([]);
  const [error, setError] = useState("");
  const [standalone, setStandalone] = useState(false);
  const [reading, setReading] = useState(false);

  function selectFolder(selection) {
    const selected = [...selection];
    const folder = selected[0]?.webkitRelativePath.split("/")[0];
    const paths = selected.map(file => ({
      file, path: file.webkitRelativePath.slice((folder?.length ?? 0) + 1),
    }));
    setError("");
    setItems([]);
    setSkipped([]);
    setWorkerId(toId(folder || ""));
    if (!folder || !paths.some(({ path }) => path === "worker.md")) {
      setError("Select the individual worker folder with worker.md at its root.");
      return;
    }
    const supported = paths.filter(({ path }) => isFactorySourcePath("workers/upload/" + path));
    if (supported.length > 120 || supported.some(({ file }) => file.size > 40_000)) {
      setError("Choose up to 120 supported files of 40,000 bytes each.");
      return;
    }
    setItems(supported);
    setSkipped(paths.filter(item => !supported.includes(item)).map(({ path }) => path));
  }

  async function submit(event) {
    event.preventDefault();
    if (!items.length) return;
    setError("");
    const prefix = "workers/" + workerId.trim() + "/";
    if (Object.keys(files).some(path => path.startsWith(prefix))) {
      setError("That worker folder already exists. Choose a different worker ID.");
      return;
    }
    setReading(true);
    try {
      const values = await Promise.all(items.map(async ({ file, path }) => {
        const destination = prefix + path;
        if (!isFactorySourcePath(destination)) throw new Error("Use a supported worker ID and folder layout.");
        const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
        if (path === "worker.md" && !text.trim()) throw new Error("worker.md is empty.");
        const content = importContents(destination, text);
        if (new TextEncoder().encode(content).length > 40_000) throw new Error(path + " exceeds 40,000 bytes after adding frontmatter.");
        return [destination, content];
      }));
      onAdd(Object.fromEntries(values), prefix + "worker.md", standalone ? "worker" : null);
    } catch (failure) {
      setError(failure instanceof TypeError ? "Worker files must contain valid UTF-8 text." : failure.message);
    } finally {
      setReading(false);
    }
  }

  return <form className="fs-add-file fs-worker-import" onSubmit={submit}>
    <p>Choose the folder with <code>worker.md</code> at its root. Markdown files under <code>skills/</code> and <code>tools/</code> keep their relative paths.</p>
    <label>Choose worker folder<input type="file" webkitdirectory="" multiple disabled={reading}
      onChange={event => selectFolder(event.target.files)}/></label>
    {items.length > 0 && <>
      <label>Worker ID<input value={workerId} onChange={event => setWorkerId(event.target.value)}
        pattern="[a-z][a-z0-9\-]{0,39}" maxLength={40} required disabled={reading}/></label>
      <ul className="fs-worker-files" aria-label="Files to import">{items.map(({ path }) => <li key={path}><code>{path}</code></li>)}</ul>
      <label className="fs-register-skill"><input type="checkbox" checked={standalone} disabled={reading}
        onChange={event => setStandalone(event.target.checked)}/> Show in Worker Chat</label>
    </>}
    {skipped.length > 0 && <details><summary>{skipped.length} unsupported {skipped.length === 1 ? "file" : "files"} skipped</summary>
      <ul className="fs-worker-files">{skipped.slice(0, 30).map(path => <li key={path}><code>{path}</code></li>)}</ul>
    </details>}
    {error && <p className="fs-error" role="alert">{error}</p>}
    <div className="fs-quick-actions">
      <button type="button" className="fs-secondary" onClick={onClose} disabled={reading}>Cancel</button>
      <button type="submit" className="primary fs-action" disabled={reading || !items.length}><FolderOpen size={15}/>
        {reading ? "Reading folder…" : "Add worker folder to draft"}</button>
    </div>
  </form>;
}

function AddFile({ mode, files, initialPath, onAdd, onClose }) {
  const uploadOnly = mode === "upload";
  const workers = Object.keys(files).map(path => /^workers\/([^/]+)\/worker\.md$/.exec(path)?.[1]).filter(Boolean);
  const [error, setError] = useState("");
  const [path, setPath] = useState(initialPath || "");
  const [file, setFile] = useState(null);
  const [kind, setKind] = useState("skill");
  const [owner, setOwner] = useState(workers[0] || "worker");
  const [tool, setTool] = useState("verify");
  const [register, setRegister] = useState(true);
  const [busy, setBusy] = useState(false);

  function selectUpload(item) {
    setError("");
    if (!item) {
      setFile(null);
      return;
    }
    if (!/\.(?:md|markdown|ya?ml)$/i.test(item.name) || item.size > 40_000) {
      setFile(null);
      setPath("");
      setError("Choose a Markdown or YAML file of up to 40,000 bytes.");
      return;
    }
    const type = /^(worker|automation|scorer)\.(?:md|markdown)$/i.exec(item.name)?.[1].toLowerCase()
      ?? (/\.ya?ml$/i.test(item.name) ? "runner" : kind);
    setFile(item);
    setKind(type);
    setPath(initialPath || pathForMarkdown(item, type, owner, tool));
  }

  return <form className="fs-add-file" onSubmit={async event => {
    event.preventDefault();
    const destination = path.trim();
    setError("");
    if (uploadOnly && !file) return setError("Choose a source file to upload.");
    if (!editableFile(destination)) return setError("Use a supported source path, such as workers/reviewer/worker.md, imports/shared.yaml, or runners/local.yaml.");
    if (Object.hasOwn(files, destination)) return setError("That file already exists.");
    setBusy(true);
    try {
      const markdown = file && new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (file && !markdown.trim()) throw new Error("Choose a nonempty source file.");
      const content = file ? importContents(destination, markdown) : starterFile(destination);
      if (new TextEncoder().encode(content).length > 40_000) throw new Error("The imported file and frontmatter exceed the 40,000 byte limit.");
      const skill = register && file && destination.startsWith("skills/") && destination.endsWith("/SKILL.md");
      onAdd({ [destination]: content }, destination, skill ? "skill" : null);
    } catch (failure) {
      setError(failure instanceof TypeError ? "The file must contain valid UTF-8 text." : failure.message);
    } finally {
      setBusy(false);
    }
  }}>
    <div className="fs-import-options">
      {uploadOnly && <label><span><Upload size={14}/> Choose Markdown or YAML</span><input type="file" required
        accept=".md,.markdown,.yaml,.yml" onChange={event => selectUpload(event.target.files[0])} disabled={busy}/></label>}
      {file && <label>File type<select value={kind} onChange={event => {
        setKind(event.target.value);
        setPath(pathForMarkdown(file, event.target.value, owner, tool));
      }} disabled={busy}>{importKinds.map(([type, label]) => <option key={type} value={type}>{label}</option>)}</select></label>}
      {file && ["worker-skill", "worker-tool"].includes(kind) && <label>Worker<select aria-label="Worker" value={owner} onChange={event => {
        setOwner(event.target.value); setPath(pathForMarkdown(file, kind, event.target.value, tool));
      }} disabled={busy}>{(workers.length ? workers : ["worker"]).map(id => <option key={id}>{id}</option>)}</select></label>}
      {file && kind === "worker-tool" && <label>Tool<select aria-label="Tool" value={tool} onChange={event => {
        setTool(event.target.value); setPath(pathForMarkdown(file, kind, owner, event.target.value));
      }} disabled={busy}>{workerToolIds.map(id => <option key={id}>{id}</option>)}</select></label>}
    </div>
    <label>Destination path<input name="path" value={path} onChange={event => setPath(event.target.value)} autoFocus={!uploadOnly}
      required placeholder="skills/review/SKILL.md" disabled={busy}/></label>
    {file && path.startsWith("skills/") && path.endsWith("/SKILL.md") && <label className="fs-register-skill"><input type="checkbox" checked={register} onChange={event => setRegister(event.target.checked)}/> Register with this factory</label>}
    <div className="fs-quick-actions">
      <button type="button" className="fs-secondary" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="primary fs-action" type="submit" disabled={busy}><FilePlus2 size={15}/>{uploadOnly ? "Add upload to draft" : "Add file"}</button>
    </div>
    {error && <p className="fs-error" role="alert">{error}</p>}
  </form>;
}

export default function FactoryStudio({ factoryId, activeRevision, initialFile, initialStage, availableWorkers, codingTemplateConfigured, onActivate, onChanged }) {
  const [factories, setFactories] = useState([]);
  const [sourceById, setSources] = useState({});
  const [fileById, setFiles] = useState({});
  const [selected, setSelected] = useState(factoryId);
  const [setup, setSetup] = useState(null);
  const [adding, setAdding] = useState(null);
  const [view, setView] = useState("source");
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState("");
  const [sourceError, setSourceError] = useState("");
  const [notice, setNotice] = useState("");
  const [loadAttempt, reload] = useState(0);
  const editor = useRef(null);
  const gutter = useRef(null);
  const openedLink = useRef(null);
  const record = factories.find(factory => factory.id === selected);
  const source = sourceById[selected];
  const current = fileById[selected] ?? "factory.yaml";
  const dirty = hasChanges(source);
  const refreshSource = selected === factoryId && activeRevision && activeRevision !== source?.revision && !dirty;
  const draft = source?.files[current] ?? "";
  const lineCount = draft.split("\n").length;

  useEffect(() => {
    setSelected(factoryId);
    setView("source");
    setAdding(null);
  }, [factoryId]);

  useEffect(() => {
    let stale = false;
    request("/factories").then(({ factories: items }) => {
      if (stale) return;
      setFactories(items);
      setSelected(value => value || factoryId || items[0]?.id);
    }).catch(error => { if (!stale) setError(error.message); });
    return () => { stale = true; };
  }, [loadAttempt, factoryId]);

  useEffect(() => {
    if (!selected || (source && !refreshSource)) return;
    let stale = false;
    request(sourcePath(selected)).then(value => {
      if (!stale) setSources(values => {
        const existing = values[selected];
        return existing?.revision === value.revision || hasChanges(existing)
          ? values : { ...values, [selected]: normalizeSource(value) };
      });
    }).catch(error => { if (!stale) setSourceError(error.message); });
    return () => { stale = true; };
  }, [selected, source, refreshSource, loadAttempt]);

  useEffect(() => {
    if (editor.current) editor.current.scrollTop = 0;
    if (gutter.current) gutter.current.scrollTop = 0;
  }, [selected, current]);

  useEffect(() => {
    if (!initialFile && !initialStage) {
      openedLink.current = null;
      return;
    }
    const key = JSON.stringify([factoryId, initialFile, initialStage]);
    if (openedLink.current === key) return;
    if (selected !== factoryId) {
      setSelected(factoryId);
      return;
    }
    if (!source) return;
    openedLink.current = key;
    if (initialStage && source.editable) {
      setView("blueprint");
      setAdding(null);
    } else if (initialFile && isFactorySourcePath(initialFile)) {
      const alternative = initialFile.replace(/\.yaml$/, ".yml");
      const path = Object.hasOwn(source.files, initialFile) ? initialFile : alternative;
      setView("source");
      if (Object.hasOwn(source.files, path)) {
        setFiles(files => ({ ...files, [factoryId]: path }));
        setAdding(null);
      } else if (source.editable) setAdding("linked");
    }
  }, [initialFile, initialStage, factoryId, selected, source]);

  function inspect(id) {
    setError("");
    setSourceError("");
    setNotice("");
    setAdding(null);
    setView("source");
    setSelected(id);
  }

  function chooseFile(path) {
    setFiles(files => ({ ...files, [selected]: path }));
  }

  function write(path, value) {
    writeFiles({ [path]: value });
  }

  function writeFiles(updates) {
    setSources(values => ({
      ...values, [selected]: { ...values[selected], files: { ...values[selected].files, ...updates } },
    }));
  }

  function openSetup(mode) {
    setError("");
    setNotice("");
    setSetup(value => value === mode ? null : mode);
  }

  function beginAdd(mode) {
    setView("source");
    setError("");
    setNotice("");
    setAdding(mode);
  }

  function addFiles(updates, path, register) {
    if (register) {
      const document = parseDocument(source.files["factory.yaml"]);
      if (document.errors.length) throw new Error("Fix factory.yaml before registering this file.");
      const setting = register === "worker" ? "standaloneWorkers" : "skills";
      const value = register === "worker" ? path.split("/")[1] : path;
      const key = ["x-blackarc", setting];
      const list = document.getIn(key, true);
      if (list && !isSeq(list)) throw new Error(`The manifest ${setting} key must be a list.`);
      if (list && !list.items.some(item => item.value === value)) document.addIn(key, value);
      else if (!list) document.setIn(key, [value]);
      updates["factory.yaml"] = document.toString();
    }
    const merged = { ...source.files, ...updates };
    if (Object.keys(merged).length > 120 || new TextEncoder().encode(JSON.stringify(merged)).length > 512_000) {
      throw new Error("This draft would exceed the factory limit of 120 files or 512 KB.");
    }
    writeFiles(updates);
    chooseFile(path);
    setAdding(null);
    setNotice("Added to draft. Select Save changes to activate it.");
  }

  async function createFactory(body, continueUpload = false) {
    setError("");
    setNotice("");
    setBusy("create");
    try {
      const created = await request("/factories", body);
      const entry = created.factory ?? created;
      setFactories(items => items.some(item => item.id === entry.id) ? items : [...items, { id: body.id, name: body.name, ...entry }]);
      if (continueUpload) {
        setSelected(entry.id || body.id);
        setView("source");
        setSourceError("");
      } else {
        inspect(entry.id || body.id);
      }
      setSetup(null);
        setNotice(body.files ? "Factory imported and validated." : "Factory created.");
      onChanged?.(entry.id || body.id);
      if (!continueUpload) onActivate?.(entry.id || body.id);
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(null);
    }
  }

  async function saveSource() {
    if (!source?.editable || !dirty || busy) return;
    setBusy("save");
    setNotice("");
    setError("");
    try {
      const saved = await request(sourcePath(selected), { files: source.files, revision: source.revision }, "PUT");
      setSources(values => ({ ...values, [selected]: normalizeSource(saved) }));
      setNotice("Factory source saved.");
      onChanged?.(selected);
    } catch (error) {
      setError(error.status === 409 ? "The factory was changed elsewhere. Your edits are still here. Copy them before reloading." : error.message);
    } finally {
      setBusy(null);
    }
  }

  return <div className="fs-studio">
    <section className="fs-factories" aria-label="Factory catalog">
      <div className="fs-section-head"><div className="fs-heading-icon"><Box size={18}/></div><h2>Factories</h2>
        <div className="fs-quick-actions">
          <button type="button" className="fs-secondary" onClick={() => openSetup("import")} disabled={Boolean(busy)} aria-expanded={setup === "import"}><Upload size={15}/> Import factory</button>
          <button type="button" className="primary fs-action" onClick={() => openSetup("create")} disabled={Boolean(busy)} aria-expanded={setup === "create"}><Plus size={15}/> New factory</button>
        </div>
      </div>

      {setup === "create" && <CreateFactory onCreate={createFactory} onClose={() => openSetup("create")} busy={busy === "create"} codingTemplateConfigured={codingTemplateConfigured}/>}
      {setup === "import" && <ImportFactory onImport={createFactory} onClose={() => openSetup("import")} busy={busy === "create"}/>}
      {factories.length > 0 && <div className="fs-catalog">
        {factories.map(factory => <button type="button" key={factory.id} className="fs-factory" aria-pressed={selected === factory.id} onClick={() => inspect(factory.id)} disabled={Boolean(busy)}>
          <span className="fs-factory-icon"><FolderOpen size={17}/></span><span><strong>{factory.name}</strong><small>{factory.id}</small></span>
          {factory.id === factoryId ? <span className="fs-active"><Check size={13}/> Active</span> : <ChevronRight size={15}/>}
        </button>)}
      </div>}
    </section>

    {error && !adding && <p className="fs-error" role="alert">{error}</p>}
    {notice && <p className="fs-notice" role="status"><Check size={15}/> {notice}</p>}

    {adding && <SourceDialog title={adding === "worker" ? "Upload worker folder" : adding === "upload" ? "Upload source file" : "New source file"}
      close={() => { setAdding(null); setError(""); }} busy={busy === "create"}>
      {error && <p className="fs-error" role="alert">{error}</p>}
      {!source ? (sourceError ? <p className="fs-error" role="alert">{sourceError}</p> : <p role="status">Loading factory source…</p>) :
        !source.editable ? <>
          <p className="fs-dialog-message">This starter factory is read-only. Create an editable factory to continue.</p>
          <CreateFactory onCreate={body => createFactory(body, true)} onClose={() => setAdding(null)} busy={busy === "create"} codingTemplateConfigured={codingTemplateConfigured}/>
        </> : adding === "worker" ? <UploadWorkerFolder files={source.files} onAdd={addFiles} onClose={() => setAdding(null)}/> :
          <AddFile key={adding + (adding === "linked" ? initialFile : "")} mode={adding} files={source.files}
            initialPath={adding === "linked" ? initialFile : null} onClose={() => setAdding(null)} onAdd={addFiles}/>}
    </SourceDialog>}

    {selected && <section className="fs-source" aria-label="Factory source editor">
      <div className="fs-section-head">
        <div className="fs-heading-icon"><FileCode2 size={18}/></div>
        <div><h2>{record?.name || selected}</h2><p>{source && (source.editable ? (dirty ? "Unsaved changes" : "Factory source") : "Read-only starter factory")}</p></div>
        <div className="fs-quick-actions">
          {selected !== factoryId && onActivate && <button type="button" className="fs-secondary" onClick={() => onActivate(selected)} disabled={Boolean(busy)}>
            Open factory<ArrowRight size={14}/>
          </button>}
          {source?.editable && <button type="button" className="primary fs-action" onClick={saveSource} disabled={!dirty || Boolean(busy)}>
            <Save size={15}/>{busy === "save" ? "Saving…" : "Save changes"}
          </button>}
        </div>
      </div>

      {source && <div className="fs-authoring-toolbar">
        {source.editable && <div className="fs-view-switch" aria-label="Factory authoring view">
          <button type="button" aria-pressed={view === "source"} onClick={() => setView("source")}><FileCode2 size={15}/> Source files</button>
          <button type="button" aria-pressed={view === "blueprint"} onClick={() => { setView("blueprint"); setAdding(null); }}><Workflow size={15}/> Blueprint editor</button>
        </div>}
        <div className="fs-quick-actions fs-file-actions" aria-label="Add factory files">
          <button type="button" className="fs-secondary" disabled={Boolean(busy)} onClick={() => beginAdd("new")}><FilePlus2 size={15}/> New source file</button>
          <button type="button" className="fs-secondary" disabled={Boolean(busy)} onClick={() => beginAdd("upload")}><Upload size={15}/> Upload source file</button>
          <button type="button" className="fs-secondary" disabled={Boolean(busy)} onClick={() => beginAdd("worker")}><FolderOpen size={15}/> Upload worker folder</button>
        </div>
      </div>}

      {sourceError && <div className="fs-block-error" role="alert">{sourceError}
        <button type="button" className="fs-secondary" onClick={() => { setSourceError(""); reload(value => value + 1); }}>Retry</button>
      </div>}
      {!source && !sourceError && <p className="fs-loading" role="status">Loading factory source…</p>}
      {source?.editable && view === "blueprint" && <BlueprintEditor key={selected + "/" + (initialStage ?? "")} initialStage={initialStage} text={source.files["factory.yaml"]} files={source.files}
        availableWorkers={selected === factoryId ? availableWorkers : undefined}
        disabled={Boolean(busy)} onChange={value => write("factory.yaml", value)}/>}
      {source && view === "source" && <div className="fs-source-body">
        <FileList files={source.files} baseline={source.baseline} current={current} onPick={chooseFile}/>
        <div className="fs-editor">
          <div className="fs-editor-bar">
            <span className="fs-current-path"><FileCode2 size={15}/><code>{current}</code></span>
            <span>{isOverridePath(current) && "Local override · "}{source.editable ? (dirty ? "Draft" : "Saved") : "Read only"}</span>
          </div>
          <div className="fs-code-canvas">
            <pre className="fs-line-numbers" ref={gutter} aria-hidden="true">{Array.from({ length: lineCount }, (_, index) => index + 1).join("\n")}</pre>
            <textarea aria-label={`Edit ${current}`} ref={editor} value={draft} readOnly={!source.editable}
              disabled={busy === "save"} onChange={event => write(current, event.target.value)}
              spellCheck={false} autoCapitalize="off" autoComplete="off"
              onScroll={event => { gutter.current.scrollTop = event.currentTarget.scrollTop; }}
              onKeyDown={event => {
                if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
                  event.preventDefault();
                  saveSource();
                }
              }}/>
          </div>
          <div className="fs-editor-meta"><span>{lineCount} {lineCount === 1 ? "line" : "lines"}</span><code title={source.revision}>Revision {source.revision?.slice(0, 8)}</code></div>
        </div>
      </div>}
    </section>}
  </div>;
}
