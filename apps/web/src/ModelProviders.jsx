import React, { useEffect, useId, useMemo, useState } from "react";
import {
  ArrowUpRight, Check, ChevronRight, CircleAlert, Copy, Cpu,
  Layers3, RefreshCw, Search, Server, Settings2,
} from "lucide-react";
import { request } from "./client";
import "./model-providers.css";

const typeLabels = {
  anthropic: "Anthropic",
  "anthropic-messages": "Anthropic Messages",
  gemini: "Google Gemini",
  google: "Google Gemini",
  ollama: "Ollama",
  openai: "OpenAI",
  "openai-compatible": "OpenAI-compatible",
  "openai-responses": "OpenAI Responses",
  "chatgpt-plan": "ChatGPT plan",
};

function providerType(type) {
  return typeLabels[type] ?? type;
}

function ProfileList({ providers, defaultProvider, selected, onSelect }) {
  return <div className="mp-directory">
    <h3>Provider profiles</h3>
    <ul>
      {providers.map(provider => <li key={provider.id}>
        <button className="mp-profile" type="button" aria-pressed={provider.id === selected} onClick={() => onSelect(provider.id)}>
          <span className="mp-profile-mark"><Server size={16} aria-hidden="true"/></span>
          <span className="mp-profile-label">
            <strong>{provider.label || provider.id}</strong>
            <small>{providerType(provider.type)}</small>
          </span>
          {provider.id === defaultProvider ? <small className="mp-default">Default</small>
            : !provider.configured && <small className="mp-unavailable">Unavailable</small>}
          <ChevronRight size={14} aria-hidden="true"/>
        </button>
      </li>)}
    </ul>
  </div>;
}

function ModelBrowser({ provider, discovery, onDiscover }) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(30);
  const [copied, setCopied] = useState(null);
  const [copyError, setCopyError] = useState(null);
  const models = [...new Set([...(provider.models ?? []), ...(discovery?.models ?? [])])].sort((a,b) => a.localeCompare(b));
  const matches = models.filter(model => model.toLowerCase().includes(query.trim().toLowerCase()));

  async function copy(model) {
    const reference = provider.id + ":" + model;
    setCopyError(null);
    setCopied(null);
    try {
      await navigator.clipboard.writeText(reference);
      setCopied(model);
    } catch {
      setCopyError(reference);
    }
  }

  return <div className="mp-browser">
    <div className="mp-browser-header">
      <div>
        <h3>{provider.label || provider.id}</h3>
        <p><span className={`mp-dot${provider.configured ? " is-configured" : ""}`} aria-hidden="true"/>
          {provider.configured ? "Configured" : "Not configured"}
          <code>{provider.id}</code>
        </p>
      </div>
      {provider.discovery && <button type="button" className="secondary mp-action" onClick={onDiscover} disabled={!provider.configured || discovery?.busy}>
        <RefreshCw size={14} aria-hidden="true"/>
        {discovery?.busy ? "Discovering…" : discovery?.models ? "Refresh models" : "Discover models"}
      </button>}
    </div>
    {discovery?.error && <p className="mp-error" role="alert"><CircleAlert size={15}/>{discovery.error}</p>}
    {discovery?.busy && <span className="sr-only" role="status">Discovering models for {provider.label || provider.id}.</span>}
    {models.length > 0 ? <>
      <div className="mp-filter">
        <label><Search size={15} aria-hidden="true"/><input type="search" value={query} placeholder="Find a model" aria-label="Find a model"
          onChange={event => { setQuery(event.target.value); setLimit(30); }}/></label>
        <span>{matches.length === models.length
          ? `${models.length} ${models.length === 1 ? "model" : "models"}`
          : `${matches.length} of ${models.length} models`}</span>
      </div>
      {matches.length > 0 ? <ul className="mp-models">{matches.slice(0, limit).map(model => <li key={model}>
        <code>{model}</code>
        <button className="mp-copy" type="button" aria-label={`Copy model reference for ${model}`} onClick={() => copy(model)}
          title={copied === model ? "Copied" : "Copy model reference"}>
          {copied === model ? <Check size={16} aria-hidden="true"/> : <Copy size={16} aria-hidden="true"/>}
        </button>
      </li>)}</ul> : <p className="mp-model-empty">No models match your search.</p>}
      {matches.length > limit && <button type="button" className="secondary mp-action mp-more" onClick={() => setLimit(value => value + 30)}>Show more models</button>}
    </> : <div className="mp-model-empty">
      <Cpu size={20} aria-hidden="true"/>
      <strong>No models listed</strong>
      <p>{discovery?.models
        ? "The provider returned no models."
        : provider.discovery && provider.configured
          ? "Discover models available to this provider profile."
          : "This profile has no model catalog available. Use a model ID supported by the provider."}</p>
    </div>}
    {copied && <p className="mp-feedback" role="status">Copied <code>{provider.id}:{copied}</code>.</p>}
    {copyError && <label className="mp-copy-fallback">Select and copy this model reference
      <input aria-label="Model reference" type="text" autoFocus readOnly value={copyError} onFocus={event => event.target.select()}/></label>}
  </div>;
}

function WorkerMappings({ workers, providers, defaultProvider }) {
  if (!workers.length) return null;

  return <div className="mp-workers">
    <div className="mp-workers-heading">
      <Layers3 size={17} aria-hidden="true"/>
      <h3>Worker model mapping</h3>
    </div>
    <ul>{workers.map(worker => {
      const model = worker.model && worker.model !== "auto" ? worker.model : null;
      const separator = model?.indexOf(":") ?? -1;
      const prefix = separator > 0 ? model.slice(0, separator) : null;
      const qualified = prefix && providers.has(prefix);
      const providerId = worker.provider ?? (qualified ? prefix : defaultProvider);
      const provider = providers.get(providerId);
      return <li key={worker.id}>
        <strong>{worker.name || worker.id}</strong>
        <div><code>{qualified ? model.slice(separator + 1) : model || "Automatic"}</code><small>{provider?.label || providerId || "No provider assigned"}</small></div>
      </li>;
    })}</ul>
  </div>;
}

function ModelAssignment({ factory, providers, defaultProvider, discoveries, onChanged }) {
  const [workerId, setWorker] = useState("");
  const [providerId, setProvider] = useState(defaultProvider ?? "");
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState("");
  const hintsId = useId();
  const provider = providers.find(item => item.id === providerId);
  const options = [...new Set([...(provider?.models ?? []), ...(discoveries[providerId]?.models ?? [])])];
  const awaitingRefresh = saved && saved.from === factory.revision && saved.to !== factory.revision;

  async function assign(event) {
    event.preventDefault();
    setError("");
    setSaved(null);
    setBusy(true);
    try {
      const result = await request("/factories/" + encodeURIComponent(factory.id) + "/models", {
        workerId, providerId, model: model.trim(), revision: factory.revision,
      }, "PUT");
      setSaved({ from: factory.revision, to: result.revision });
      onChanged?.();
    } catch (failure) {
      setError(failure.status === 409 ? "Factory source changed. Review the current mapping before applying your selection again." : failure.message);
      if (failure.status === 409) onChanged?.();
    } finally {
      setBusy(false);
    }
  }

  return <form className="mp-assign" onSubmit={assign}>
    <label>Worker<select value={workerId} onChange={event => setWorker(event.target.value)} required>
      <option value="" disabled>Select a worker</option>
      {factory.workers.map(worker => <option key={worker.id} value={worker.id}>{worker.name || worker.id}</option>)}
    </select></label>
    <label>Provider<select value={providerId} onChange={event => { setProvider(event.target.value); setModel(""); }} required>
      <option value="" disabled>Select a provider</option>
      {providers.map(item => <option key={item.id} value={item.id}>{item.label || item.id}</option>)}
    </select></label>
    <label>Model ID<input value={model} onChange={event => setModel(event.target.value)} placeholder="Enter a model ID"
      list={options.length ? hintsId : undefined} required autoComplete="off"/></label>
    {options.length > 0 && <datalist id={hintsId}>{options.map(value => <option key={value} value={value}/>)}</datalist>}
    <button className="primary mp-action" disabled={busy || awaitingRefresh || !workerId || !provider || !model.trim()} type="submit">
      {busy ? "Applying…" : "Assign model"}
    </button>
    {error && <p className="mp-error" role="alert"><CircleAlert size={15}/>{error}</p>}
    {saved && <p className="mp-feedback" role="status"><Check size={14}/> Worker model assigned.</p>}
  </form>;
}

export default function ModelProviders({ factory, onChanged }) {
  const [catalog, setCatalog] = useState(null);
  const [error, setError] = useState("");
  const [selection, setSelection] = useState(null);
  const [discoveries, setDiscoveries] = useState({});
  const [version, retry] = useState(0);
  const profiles = useMemo(() => new Map((catalog?.providers ?? []).map(provider => [provider.id, provider])), [catalog]);
  const selected = profiles.get(selection) || profiles.get(catalog?.defaultProvider) || profiles.values().next().value;
  const configured = (catalog?.providers ?? []).filter(provider => provider.configured);

  useEffect(() => {
    let stale = false;
    request("/providers").then(result => {
      if (!stale) setCatalog(result);
    }).catch(failure => {
      if (!stale) setError(failure.message);
    });
    return () => { stale = true; };
  }, [version]);

  async function discover(id) {
    setDiscoveries(values => ({ ...values, [id]: { ...values[id], busy: true, error: "" } }));
    try {
      const result = await request("/providers/" + encodeURIComponent(id) + "/discover", {});
      setDiscoveries(values => ({ ...values, [id]: { models: result.models, busy: false } }));
    } catch (failure) {
      setDiscoveries(values => ({ ...values, [id]: { ...values[id], busy: false, error: failure.message } }));
    }
  }

  return <section className="mp-panel" aria-label="Model providers">
    <div className="mp-header">
      <div className="mp-heading-icon"><Settings2 size={19} aria-hidden="true"/></div>
      <h2>Model providers</h2>
      {profiles.size > 0 && <small className="mp-total">{configured.length} configured</small>}
    </div>
    {error ? <div className="mp-error mp-panel-message" role="alert">
      <CircleAlert size={17}/>{error}
      <button type="button" className="secondary mp-action" onClick={() => { setError(""); retry(value => value + 1); }}>Retry</button>
    </div> : !catalog ? <p className="mp-panel-message" role="status">Loading providers…</p> : selected ? <>
      <div className="mp-workspace">
        <ProfileList providers={catalog.providers} defaultProvider={catalog.defaultProvider} selected={selected.id} onSelect={setSelection}/>
        <ModelBrowser key={selected.id} provider={selected} discovery={discoveries[selected.id]} onDiscover={() => discover(selected.id)}/>
      </div>
    </> : <div className="mp-panel-message mp-zero"><Cpu size={19} aria-hidden="true"/>
      <div><strong>No provider profiles configured</strong><p>Set <code>BSF_PROVIDERS</code> on the server to add hosted or local model profiles.</p></div>
    </div>}
    {catalog && <WorkerMappings workers={factory?.workers ?? []} providers={profiles} defaultProvider={catalog.defaultProvider}/>}
    {factory?.editable && factory.revision && factory.workers?.length > 0 && configured.length > 0 &&
      <ModelAssignment key={factory.id} factory={factory} providers={configured}
        defaultProvider={configured.find(provider => provider.id === catalog.defaultProvider)?.id ?? configured[0].id}
        discoveries={discoveries} onChanged={onChanged}/>}
    {selected && <div className="mp-reference"><ArrowUpRight size={15} aria-hidden="true"/>Set <code>model: "provider-id:model-id"</code> in an editable worker YAML file in Factory Studio.</div>}
  </section>;
}
