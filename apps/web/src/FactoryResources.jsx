import React from "react";
import AutomationStudio from "./AutomationStudio";
import ComposioBindings from "./ComposioBindings";
import McpConnections from "./McpConnections";

export default function FactoryResources({ factory, view, hook, onRun, onChanged }) {
  if (view === "automation") return <AutomationStudio key={hook ? JSON.stringify(hook) : factory.id} hook={hook} factory={factory} onRun={onRun} onChanged={onChanged}/>;
  return <div className="factory-grid integrations">
    <McpConnections factory={factory} onChanged={onChanged}/>
    <ComposioBindings factory={factory} onChanged={onChanged}/>
    <section className="panel configuration">
      <div className="section-heading"><h2>Skills and tools</h2></div>
      <ul className="automation-list">
        {(factory.skills ?? []).map(({ path }) => <li key={path}><code>{path}</code><small>Skill</small></li>)}
        {(factory.tools ?? []).map((tool) => <li key={tool}><code>{tool}</code><small>Workspace</small></li>)}
        {(factory.customTools ?? []).map((tool) => <li key={tool}><code>{tool}</code><small>HTTP</small></li>)}
        {Object.entries(factory.mcp ?? {}).flatMap(([profile, tools]) => tools.map((tool) =>
          <li key={profile + "/" + tool}><code>{profile}/{tool}</code><small>MCP</small></li>))}
      </ul>
    </section>
  </div>;
}
