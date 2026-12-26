import React, { useEffect, useState } from "react";
import { ArrowDownToLine, Check, CircleAlert, Clock3, FileText, History, PenLine, RefreshCw, Save } from "lucide-react";
import { request } from "./client";
import "./artifact-review.css";

const markdown = /\.(?:md|markdown)$/i;
const dateLabel = time => time ? new Date(time).toLocaleString() : "";
const sourceLabels = { worker: "Worker", agent: "Worker", generated: "Worker", operator: "Operator", human: "Operator", revision: "Worker revision" };

function DocumentPreview({ text, formatted, renderMarkdown }) {
  if (!text) return <p className="ar-empty">This document is empty.</p>;
  return formatted ? <div className="ar-preview">{renderMarkdown(text)}</div> : <pre className="ar-preview ar-plain">{text}</pre>;
}

export function DeliverablePreview({ endpoint, path, renderMarkdown }) {
  const [text, setText] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    fetch(endpoint, { signal: abort.signal, cache: "no-store" }).then(response => {
      if (!response.ok) throw new Error("This deliverable could not be previewed as text.");
      return response.text();
    }).then(value => {
      if (!abort.signal.aborted) setText(value);
    }).catch(failure => {
      if (!abort.signal.aborted) setError(failure.message);
    });
    return () => abort.abort();
  }, [endpoint]);

  return <div className="ar-drawer-body">
    <div className="ar-bar"><code>{path}</code><a className="secondary" href={endpoint} download><ArrowDownToLine size={15}/> Download</a></div>
    {error ? <p className="error" role="alert"><CircleAlert size={16}/>{error}</p> : text === null
      ? <p role="status">Loading deliverable…</p>
      : <DocumentPreview text={text} formatted={markdown.test(path)} renderMarkdown={renderMarkdown}/>}
  </div>;
}

function VersionDetails({ record }) {
  const version = record.versions.find(item => item.revision === record.revision);
  if (!version) return null;
  return <div className="ar-version-details">
    <div><Clock3 size={15}/><span>{sourceLabels[version.source] || version.source}{version.time && " · " + dateLabel(version.time)}</span></div>
    {version.note && <p>{version.note}</p>}
  </div>;
}

export default function ArtifactReview({ endpoint, reviewId, summary, onUpdated, onDirtyChange, renderMarkdown }) {
  const [selection, setSelection] = useState({ revision: null });
  const [selectedPath, selectFile] = useState("");
  const [record, setRecord] = useState(null);
  const [draft, setDraft] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const file = record?.files.find(item => item.path === selectedPath) || record?.files[0];
  const dirty = draft !== null && draft !== file?.text;
  const older = record && record.revision !== record.latestRevision;
  const replaced = Boolean(record && summary && summary.id !== record.id);
  const staleVersion = Boolean(record && summary?.id === record.id && summary.revision > record.latestRevision);
  const canEdit = Boolean(file && record?.canEdit && !older && !replaced && !staleVersion && !summary?.pending);

  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  useEffect(() => {
    let stale = false;
    const query = new URLSearchParams();
    if (reviewId) query.set("reviewId", reviewId);
    if (selection.revision != null) query.set("revision", String(selection.revision));
    setLoading(true);
    setError("");
    request(endpoint + (query.size ? "?" + query : "")).then(value => {
      if (!stale) setRecord(value);
    }).catch(failure => {
      if (!stale) setError(failure.message);
    }).finally(() => {
      if (!stale) setLoading(false);
    });
    return () => { stale = true; };
  }, [endpoint, reviewId, selection]);

  function chooseRevision(revision) {
    setNotice("");
    setDraft(null);
    setSelection({ revision });
  }

  async function save(event) {
    event.preventDefault();
    if (!canEdit || !dirty || saving) return;
    setError("");
    setNotice("");
    setSaving(true);
    try {
      const saved = await request(endpoint, { id: record.id, revision: record.revision, path: file.path, text: draft }, "PUT");
      setRecord(saved);
      setDraft(null);
      setNotice(`Saved revision ${saved.revision}.`);
      onUpdated?.();
    } catch (failure) {
      setError(failure.status === 409
        ? "The review changed while you were editing. Your draft is still here. Copy it before loading the latest revision."
        : failure.message);
      if (failure.status === 409) onUpdated?.();
    } finally { setSaving(false); }
  }

  async function copyDraft() {
    try {
      await navigator.clipboard.writeText(draft);
      setNotice("Unsaved draft copied.");
    } catch { setNotice("Select the text in the draft editor to copy it."); }
  }

  if (!record) return <div className="ar-drawer-body">
    {error ? <div className="error" role="alert"><CircleAlert size={16}/>{error}<button type="button" className="secondary"
      onClick={() => chooseRevision(selection.revision)}>Retry</button></div> : <p role="status">Loading review…</p>}
  </div>;

  const versions = [...record.versions].sort((left, right) => right.revision - left.revision);
  return <div className="ar-drawer-body">
    <div className="ar-toolbar">
      <label><History size={16}/> <span>Revision</span><select aria-label="Review revision" value={record.revision}
        disabled={loading || saving || draft !== null} onChange={event => chooseRevision(Number(event.target.value))}>
        {versions.map(version => <option key={version.revision} value={version.revision}>v{version.revision}{version.revision === record.latestRevision ? " · Latest" : ""}</option>)}
      </select></label>
      <span className={older || replaced || staleVersion ? "ar-pill ar-historical" : "ar-pill"}>
        {older || replaced || staleVersion ? "Previous revision" : draft !== null ? "Editing" : canEdit ? "Latest draft" : summary?.pending ? "Revision in progress" : "Read only"}
      </span>
      <button type="button" className="secondary" disabled={loading || saving || draft !== null} onClick={() => chooseRevision(null)}>
        <RefreshCw size={14}/> Load latest
      </button>
    </div>
    {replaced && <p className="ar-warning">This review belongs to an earlier gate. Open the current gate to edit its draft.</p>}
    {staleVersion && !replaced && <p className="ar-warning">Revision {summary.revision} is now available. Load the latest revision to review it.</p>}
    <VersionDetails record={record}/>
    {error && <p className="error" role="alert"><CircleAlert size={16}/>{error}</p>}
    {notice && <p className="ar-notice" role="status"><Check size={16}/>{notice}</p>}
    {loading ? <p role="status">Loading revision…</p> : file ? <>
      <div className="ar-bar">
        <label><FileText size={16}/><span>File</span><select aria-label="Review file" value={file.path} disabled={saving || draft !== null} onChange={event => {
          selectFile(event.target.value); setNotice(""); setError("");
        }}>{record.files.map(item => <option key={item.path} value={item.path}>{item.path}</option>)}</select></label>
        {canEdit && draft === null && <button type="button" className="primary" onClick={() => {
          setDraft(file.text); setError(""); setNotice("");
        }}><PenLine size={15}/> Edit file</button>}
      </div>
      {draft !== null ? <form className="ar-editor" onSubmit={save}>
        <label><span className="sr-only">Edit {file.path}</span><textarea value={draft} onChange={event => setDraft(event.target.value)}
          spellCheck={false} aria-label={`Edit ${file.path}`} disabled={saving}/></label>
        <div className="ar-actions">
          <button type="button" className="secondary" disabled={saving} onClick={copyDraft}>Copy draft</button>
          <button type="button" className="secondary" disabled={saving} onClick={() => { setDraft(null); setError(""); setNotice(""); }}>
            {dirty ? "Discard edit" : "Exit editing"}
          </button>
          <button type="submit" className="primary" disabled={!dirty || !canEdit || saving}><Save size={15}/>{saving ? "Saving…" : "Save revision"}</button>
        </div>
      </form> : <DocumentPreview text={file.text} formatted={markdown.test(file.path)} renderMarkdown={renderMarkdown}/>}
    </> : record.output ? <DocumentPreview text={record.output} formatted renderMarkdown={renderMarkdown}/> : <p className="ar-empty">There is no document to preview in this revision.</p>}
  </div>;
}
