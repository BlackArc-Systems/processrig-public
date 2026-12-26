import React, { useState } from "react";
import { parseDocument } from "yaml";
import { request } from "./client";

export default function RunnerTools({ factory, onChanged }) {
  const [editing, edit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const workers = factory.workers.filter(({ id, runner }) => runner && !id.startsWith("@"));
  async function save(event) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError("");
    try {
      const endpoint = "/factories/" + encodeURIComponent(factory.id) + "/source";
      const { revision, files } = await request(endpoint);
      if (revision !== factory.revision) throw new Error("The factory changed. Reload before adding the script.");
      const name = data.name.trim();
      const manifest = parseDocument(files["factory.yaml"]);
      if (manifest.hasIn(["x-blackarc", "runnerTools", name])) throw new Error("That tool already exists. Edit its definition in Blueprint & files.");
      const argv = data.argv.split("\n").map((line) => line.trim()).filter(Boolean);
      const inputs = Object.fromEntries(argv.flatMap((arg) => {
        const match = /^\{([a-z][a-z0-9_]{0,39})\}$/.exec(arg);
        return match ? [[match[1], match[1].replaceAll("_", " ")]] : [];
      }));
      manifest.setIn(["x-blackarc", "runnerTools", name], { description: data.description.trim(), argv, inputs });
      manifest.setIn(["x-blackarc", "tools"], [...factory.tools, name]);
      const path = "workers/" + data.worker + "/worker.md";
      const text = files[path];
      const header = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(text ?? "");
      if (header?.index !== 0) throw new Error("Choose a worker with a local worker.md file.");
      const worker = factory.workers.find(({ id }) => id === data.worker);
      const document = parseDocument(header[1]);
      document.setIn(["x-blackarc", "tools"], [...new Set([...(worker.tools ?? factory.tools), name])]);
      await request(endpoint, { revision, files: { ...files, "factory.yaml": manifest.toString(),
        [path]: "---\n" + document.toString() + "---\n" + text.slice(header[0].length) } }, "PUT");
      edit(false);
      onChanged?.();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }
  return <section className="panel configuration">
    <div className="section-heading"><div><h2>Runner scripts</h2><p>Expose a command installed in an approved worker runner.</p></div>
      {factory.editable && workers.length > 0 && <button className="secondary" onClick={() => edit(!editing)}>{editing ? "Cancel" : "Add runner script"}</button>}
    </div>
    {factory.editable && !workers.length && <p>Assign a named runner to a local worker to add a script.</p>}
    {(factory.runnerTools ?? []).map(({ name, description }) => <div key={name} className="runner-script-row">
      <code>{name}</code><span>{description}</span>
      <small>{workers.filter(({ tools }) => !tools || tools.includes(name)).map(({ name }) => name).join(", ") || "No assigned worker"}</small>
    </div>)}
    {editing && <form className="schedule-form" onSubmit={save}>
      <label>Tool name<input name="name" required pattern="script_[a-z][a-z_]{0,39}" placeholder="script_parse_plan"/></label>
      <label>Worker<select name="worker">{workers.map(({ id, name, runner }) => <option key={id} value={id}>{name} · {runner}</option>)}</select></label>
      <label className="schedule-wide">Description<input name="description" required maxLength={1000}/></label>
      <label className="schedule-wide">Command and arguments<textarea name="argv" required rows={4} placeholder={"python3\n/opt/tools/parse.py\n--input\n{path}"}/>
        <small>Enter one argument per line. Use {"{name}"} for a worker-provided argument.</small></label>
      <div className="schedule-wide schedule-actions"><button className="primary" disabled={busy}>Save runner script</button></div>
    </form>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
