import { normalizeLifecycleHooks } from '../../automation/src/lifecycle.mjs';
import { normalizeMcpBindings } from '../../mcp-tools/src/index.mjs';
import { normalizeSchedules, normalizePoll } from '../../automation/src/index.mjs';
import { providerId } from '../../model-providers/src/config.mjs';
import { normalizeHttpToolIds } from '../../http-tools/src/index.mjs';
import { normalizeComposioBindings } from '../../composio/src/index.mjs';
import { componentName, normalizeRunner, normalizeWebhook, normalizeNetwork } from '../../factory-policy/src/index.mjs';
import { loadEvaluation } from '../../evaluation/src/load.mjs';
import { normalizeRunnerTools } from '../../sandbox/src/runner-tools.mjs';
import { compileHooks, executionSettings, factoryRepositories } from './semantics.mjs';
import { sharedFactoryValidationShape } from './shared-prompts.mjs';
import { createHash } from 'node:crypto';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { parseDocument } from 'yaml';

const schemaRoot = new URL('../../../reference/open-factory-spec/schemas/', import.meta.url);
let validators;

async function loadValidators() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  const schemas = await readdir(schemaRoot);
  for (const name of schemas.filter(name => name.endsWith('.schema.json'))) {
    const schema = JSON.parse(await readFile(new URL(name, schemaRoot), 'utf8'));
    ajv.addSchema(schema, name);
  }
  return ajv;
}

function parseYaml(source, file) {
  const document = parseDocument(source, { uniqueKeys: true });
  if (document.errors.length) {
    throw new Error(`${file}: ${document.errors[0].message}`);
  }
  try {
    return document.toJS({ maxAliasCount: 0 });
  } catch (error) {
    throw new Error(`${file}: ${error.message}`, { cause: error });
  }
}

function validate(ajv, schema, value, file) {
  const check = ajv.getSchema(`${schema}.schema.json`);
  if (!check(value)) {
    const errors = check.errors.map(error => `${error.instancePath || '/'} ${error.message}`);
    throw new Error(`${file}: ${errors.join(', ')}`);
  }
}

export async function loadFactory(root, { sharedSources, pins } = {}) {
  const directory = await realpath(root);
  const ajv = await (validators ??= loadValidators());
  const files = new Map();
  let entries = async function (path) {
    const actual = await realpath(resolve(directory, path)).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!actual) return [];
    if (actual !== resolve(directory, path)) throw new Error(path + ': symlinks are not supported');
    return (await readdir(actual, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  };
  let read = async function (path) {
    const actual = await realpath(resolve(directory, path));
    const fromRoot = relative(directory, actual);
    if (isAbsolute(path) || path.split('/').includes('..') || path.includes('\\') ||
        actual !== resolve(directory, path) || fromRoot === '..' || fromRoot.startsWith(`..${sep}`)) {
      throw new Error(`${path}: file must be inside the factory directory`);
    }
    const bytes = await readFile(actual);
    const contents = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n');
    files.set(path, contents);
    return contents;
  };

  let manifest = parseYaml(await read('factory.yaml'), 'factory.yaml');
  validate(ajv, 'factory', sharedFactoryValidationShape(manifest), 'factory.yaml');
  let imports = [];
  let isCanonicalSharedId = () => false;
  if (manifest.extends !== undefined || manifest.blueprint?.extends || (await entries('imports')).length) {
    const shared = await import('./shared.mjs');
    const resolved = await shared.resolveSharedFactory({
      manifest, entries, read, validate: (kind, data, file) => validate(ajv, kind, data, file),
      parseYaml, registrations: sharedSources, pins,
    });
    ({ manifest, entries, read, provenance: imports } = resolved);
    isCanonicalSharedId = shared.isCanonicalSharedId;
    validate(ajv, 'factory', manifest, 'factory.yaml');
  }
  const extension = manifest['x-blackarc'] ?? {};
  const repositories = factoryRepositories(manifest);
  const defaults = manifest.workerDefaults ?? manifest.agentDefaults ?? {};
  const policy = extension.governance ?? {};
  if (!policy || typeof policy !== 'object' || Array.isArray(policy) ||
      Object.keys(policy).some((key) => key !== 'protectedPaths' &&
        (!['requireSpecApproval', 'allowAutomaticDelivery'].includes(key) || typeof policy[key] !== 'boolean'))) {
    throw new Error('factory.yaml: invalid governance settings');
  }
  const protectedPaths = policy.protectedPaths ?? [];
  if (!Array.isArray(protectedPaths) || protectedPaths.length > 40 || protectedPaths.some((path) =>
    typeof path !== 'string' || path.length > 200 || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(path) ||
    path.split('/').some((part) => ['.', '..'].includes(part)))) {
    throw new Error('factory.yaml: governance.protectedPaths must contain relative repository paths');
  }
  const governance = { networkPolicy: normalizeNetwork(manifest.networkPolicy), secretNames: manifest.secrets ?? [],
    hooks: compileHooks(manifest.hooks ?? [], repositories.lookup, 'factory.yaml'), requireSpecApproval: policy.requireSpecApproval === true,
    allowAutomaticDelivery: policy.allowAutomaticDelivery !== false, protectedPaths };
  async function resources(folder, schema, normalize) {
    const result = [];
    for (const entry of await entries(folder)) {
      if (!/\.ya?ml$/.test(entry.name)) continue;
      const id = entry.name.replace(/\.ya?ml$/, '');
      const file = folder + '/' + entry.name;
      if (!(componentName.test(id) || (schema === 'runner' && isCanonicalSharedId(id))) ||
          result.some((item) => item.id === id)) throw new Error(file + ': invalid or duplicate resource name');
      const data = parseYaml(await read(file), file);
      validate(ajv, schema, data, file);
      result.push(normalize(id, data));
    }
    return result;
  }
  const runners = await resources('runners', 'runner', normalizeRunner);
  const webhooks = await resources('webhooks', 'webhook', normalizeWebhook);
  const promptConfig = extension.systemPrompt;
  let systemPrompt;
  if (typeof promptConfig === 'string') {
    systemPrompt = promptConfig.trim();
  } else if (promptConfig && typeof promptConfig.file === 'string') {
    systemPrompt = (await read(promptConfig.file)).trim();
  } else if (promptConfig !== undefined) {
    throw new Error('factory.yaml: x-blackarc.systemPrompt must be text or a local file reference');
  }
  if (systemPrompt !== undefined && (!systemPrompt || systemPrompt.length > 24000)) {
    throw new Error('factory.yaml: x-blackarc.systemPrompt must contain 1 to 24,000 characters');
  }
  const workspaceTools = ['list_files', 'read_file', 'write_file', 'delete_file', 'verify'];
  const runnerTools = normalizeRunnerTools(extension.runnerTools);
  const allowedTools = [...workspaceTools, 'read_diff', ...runnerTools.map(({ name }) => name)];
  if (extension.githubDelivery !== undefined && !['manual', 'automatic'].includes(extension.githubDelivery)) {
    throw new Error('factory.yaml: x-blackarc.githubDelivery must be manual or automatic');
  }
  const projects = extension.projects;
  if (projects !== undefined && (!Array.isArray(projects) || projects.some((id) => typeof id !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(id)))) {
    throw new Error('factory.yaml: x-blackarc.projects must list registered project IDs');
  }
  const toolIds = extension.tools ?? workspaceTools;
  if (!Array.isArray(toolIds) || toolIds.some((id) => !allowedTools.includes(id))) {
    throw new Error('factory.yaml: x-blackarc.tools must list supported workspace tools');
  }
  const skillPaths = extension.skills ?? [];
  if (!Array.isArray(skillPaths) || skillPaths.length > 20 || skillPaths.some((path) =>
    typeof path !== 'string' || !/^skills\/(?:[a-zA-Z0-9_-]+\/)*SKILL\.md$/.test(path))) {
    throw new Error('factory.yaml: x-blackarc.skills must list up to 20 skill paths');
  }
  async function discoverSkills(path, depth = 0) {
    if (depth > 8) throw new Error(path + ': skill folders exceed the depth limit');
    const found = [];
    for (const entry of await entries(path)) {
      if (entry.isDirectory()) found.push(...await discoverSkills(path + '/' + entry.name, depth + 1));
      else if (entry.name === 'SKILL.md') found.push(path + '/' + entry.name);
    }
    return found;
  }
  async function loadSkills(paths) {
    if (paths.length > 40) throw new Error('A factory or worker cannot load more than 40 skills');
    const loaded = await Promise.all(paths.map(async (path) => {
    const content = (await read(path)).trim();
    if (!content || content.length > 32_000) throw new Error(path + ': skills must contain 1 to 32,000 characters');
      const match = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(content);
      const name = match?.index === 0 ? parseYaml(match[1], path)?.name : null;
      return { path, content, name: typeof name === 'string' && name.trim() ? name.trim() : path.split('/').at(-2) };
    }));
    if (new Set(loaded.map(({ name }) => name)).size !== loaded.length) throw new Error('Duplicate skill names at the same scope');
    return loaded;
  }
  const skills = await loadSkills([...new Set([...await discoverSkills('skills'), ...skillPaths])]);
  const mcp = normalizeMcpBindings(extension.mcp);
  const composio = normalizeComposioBindings(extension.composio ?? []);
  const customTools = normalizeHttpToolIds(extension.customTools);
  const workers = [];
  const defaultHooks = compileHooks(defaults.hooks ?? [], repositories.lookup, 'factory.yaml workerDefaults');
  for (const entry of await entries('workers')) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    const file = `workers/${id}/worker.md`;
    const body = await read(file);
    const match = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(body);
    if (!match || match.index !== 0) throw new Error(`${file}: YAML frontmatter is required`);
    const data = parseYaml(match[1], file) ?? {};
    validate(ajv, 'worker', data, file);
    if (data.extends || (manifest.blueprint && data.spawnableBy !== undefined)) {
      throw new Error(`${file}: inherited workers and dynamic spawning require a resolver or spawn runtime`);
    }
    const prompt = body.slice(match[0].length).trim();
    if (!prompt) throw new Error(`${file}: worker prompt is required`);
    const settings = executionSettings(data, defaults);
    if (typeof settings.model !== 'string' || !settings.model.trim()) throw new Error(file + ': a worker or factory default must select a model');
    const provider = data['x-blackarc']?.provider;
    if (provider !== undefined && (typeof provider !== 'string' || !providerId.test(provider))) {
      throw new Error(file + ': x-blackarc.provider must be a provider profile ID');
    }
    const workerTools = data['x-blackarc']?.tools;
    const workerSkills = data['x-blackarc']?.skills;
    const commands = data['x-blackarc']?.commands;
    if (commands !== undefined && (!Array.isArray(commands) || commands.length > 20 ||
        new Set(commands).size !== commands.length || commands.some((name) => typeof name !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(name)))) {
      throw new Error(file + ': worker commands must be unique command names without a slash');
    }
    if (workerTools !== undefined && (!Array.isArray(workerTools) || workerTools.some((tool) => !allowedTools.includes(tool)))) {
      throw new Error(file + ': worker tools must list supported workspace tools');
    }
    const localSkills = await loadSkills(await discoverSkills('workers/' + id + '/skills'));
    const skillList = [...localSkills, ...skills.filter((skill) => !localSkills.some(({ name }) => name === skill.name))];
    const selects = (skill, value) => skill.path === value || skill.name === value;
    if (workerSkills !== undefined && (!Array.isArray(workerSkills) || workerSkills.some((value) => !skillList.some((skill) => selects(skill, value))))) {
      throw new Error(file + ': worker skills must list available names or paths');
    }
    const localTools = [];
    for (const entry of await entries('workers/' + id + '/tools')) {
      if (!entry.name.endsWith('.md')) continue;
      const name = entry.name.slice(0, -3);
      if (!allowedTools.includes(name) || (workerTools && !workerTools.includes(name))) throw new Error(file + ': invalid scoped tool ' + name);
      const path = 'workers/' + id + '/tools/' + entry.name;
      const content = (await read(path)).trim();
      if (!content || content.length > 4000) throw new Error(path + ': expected up to 4,000 characters of tool instructions');
      localTools.push({ name, path, content });
    }
    const runner = data.runner ?? defaults.runner;
    if (runner && !runners.some((item) => item.id === runner)) throw new Error(file + ': unknown runner ' + runner);
    workers.push({
      id, name: data['x-blackarc']?.displayName ?? id, role: data.workerRole ?? 'custom',
      description: data.description ?? '', prompt, ...settings,
      provider, tools: workerTools ?? (localTools.length ? localTools.map(({ name }) => name) : undefined), localTools,
      commands,
      skills: skillList.filter((skill) => !workerSkills || workerSkills.some((value) => selects(skill, value))),
      runner, networkPolicy: normalizeNetwork(data.networkPolicy), secretNames: data.secrets ?? defaults.secrets ?? governance.secretNames,
      hooks: [...(data.hooks ? compileHooks(data.hooks, repositories.lookup, file) : defaultHooks), ...governance.hooks],
      mcpServers: data.mcpServers ?? defaults.mcpServers ?? manifest.mcpServers,
      requiredRepos: (data.requiredRepos ?? []).map((reference) => repositories.lookup(reference, file).key),
      spawnableBy: data.spawnableBy,
    });
  }
  const byWorker = new Map(workers.map(worker => [worker.id, worker]));
  const blueprint = manifest.blueprint;
  const foremen = workers.filter(worker => worker.role === 'foreman');
  if (foremen.length !== 1 || (blueprint && foremen[0].id !== blueprint.worker)) {
    throw new Error('factory.yaml: the blueprint worker must be the only foreman');
  }
  for (const worker of workers) {
    if (worker.spawnableBy?.some((id) => !byWorker.has(id))) throw new Error('Unknown worker in spawnableBy for ' + worker.id);
    worker.spawnableBy ??= blueprint ? undefined : worker.role === 'foreman' ? [] : [foremen[0].id];
  }
  const stages = [];
  const globalIds = new Set();
  const containment = new Map();
  const targets = (edges) => typeof edges === 'string' ? [edges] : edges.map(({ stage }) => stage);

  async function compileScope(scope, parentId = null, ancestors = new Set()) {
    const location = parentId || 'blueprint';
    if (ancestors.has(scope.worker)) throw new Error(location + ': nested scope worker containment must be acyclic');
    const parentWorkers = new Set([...ancestors, scope.worker]);
    const entries = Object.entries(scope.stages);
    const ids = new Set(entries.map(([id]) => id));
    const start = targets(scope.start.to);
    const outgoing = new Map(entries.map(([id, stage]) => [id, targets(stage.to)]));
    if (start.some((id) => !ids.has(id))) throw new Error(`${location}: start must target a child stage`);
    for (const [id, edges] of outgoing) {
      if (edges.some((target) => target !== 'end' && !ids.has(target))) {
        throw new Error(`${id}: transitions must target a sibling stage or end`);
      }
    }
    const parallel = scope['x-blackarc']?.parallel === true;
    const dependencies = new Map();
    if (parallel) {
      if (entries.length > 24) throw new Error(location + ': parallel scopes accept up to 24 branch stages');
      for (const [id, stage] of entries) {
        const needs = stage['x-blackarc']?.needs ?? [];
        if (stage.stages || stage.gates || stage.to !== 'end' || !Array.isArray(needs) ||
            new Set(needs).size !== needs.length || needs.some((other) => other === id || !ids.has(other))) {
          throw new Error(id + ': parallel branches must be leaf stages with to: end and valid needs; put approvals on the scope');
        }
        dependencies.set(id, needs);
      }
      const resolved = new Set();
      while (resolved.size < entries.length) {
        const layer = [...dependencies].filter(([id, needs]) => !resolved.has(id) && needs.every((other) => resolved.has(other)));
        if (!layer.length) throw new Error(location + ': cyclic parallel dependencies');
        for (const [id] of layer) resolved.add(id);
      }
    }
    const exits = new Set(['end']);
    let previous;
    do {
      previous = exits.size;
      for (const [id, edges] of outgoing) {
        if (edges.some((target) => exits.has(target))) exits.add(id);
      }
    } while (previous !== exits.size);
    if (!start.some((id) => exits.has(id))) throw new Error(`${location}: end must be reachable from start`);

    for (const [id, stage] of entries) {
      if (globalIds.has(id)) throw new Error(`Stage ${id}: duplicate stage ID`);
      globalIds.add(id);
      if (stage.extends) throw new Error(`Stage ${id}: imported blueprints require a resolver`);
      if (!byWorker.has(stage.worker)) throw new Error(`Stage ${id}: unknown worker ${stage.worker}`);
      if ((parentId || stage.stages) && stage.worker === foremen[0].id) throw new Error(`Stage ${id}: the root foreman cannot staff nested scopes`);
      if (!parallel && stage['x-blackarc']?.needs !== undefined) throw new Error(id + ': needs requires a parallel scope');
      const rejectTo = stage['x-blackarc']?.rejectTo;
      if (rejectTo !== undefined && (parallel || !stage.gates || rejectTo === id || !ids.has(rejectTo))) {
        throw new Error(id + ': rejectTo requires a gate and must target another stage in the same scope');
      }
      if (stage['x-blackarc']?.parallel === true && !stage.stages) throw new Error(id + ': parallel requires a nested scope');
      const gates = Object.entries(stage.gates ?? {}).map(([gateId, gate]) => ({ id: gateId, ...gate }));
      const normalized = {
        id, parentId, name: stage.displayName ?? id, worker: stage.worker,
        description: stage.description ?? '', inputs: stage.inputs, outputs: stage.outputs,
        to: stage.to, gates, needs: dependencies.get(id), rejectTo,
      };
      if (stage.stages) {
        if (!containment.has(scope.worker)) containment.set(scope.worker, new Set());
        containment.get(scope.worker).add(stage.worker);
        stages.push({ ...normalized, kind: 'scope', start: stage.start.to, parallel: stage['x-blackarc']?.parallel === true });
        await compileScope(stage, id, parentWorkers);
      } else {
        const prompt = typeof stage.prompt === 'string' ? stage.prompt : (await read(stage.prompt.file)).trim();
        if (!prompt) throw new Error(`Stage ${id}: stage prompt is required`);
        stages.push({ ...normalized, kind: 'worker', prompt, promptFile: stage.prompt?.file });
      }
    }
  }

  if (blueprint?.['x-blackarc']?.parallel === true) throw new Error('Parallel execution must be inside a nested scope');
  if (blueprint) await compileScope(blueprint);
  const visitedWorkers = new Set();
  function checkContainment(id, active = new Set()) {
    if (active.has(id)) throw new Error('Blueprint worker containment must be acyclic');
    if (visitedWorkers.has(id)) return;
    active.add(id);
    for (const child of containment.get(id) ?? []) checkContainment(child, active);
    active.delete(id);
    visitedWorkers.add(id);
  }
  for (const worker of containment.keys()) checkContainment(worker);
  const blueprints = blueprint ? [{
    id: 'coding-workflow', name: extension.blueprintName || 'Coding workflow', start: blueprint.start.to, stages, worker: blueprint.worker,
    description: manifest.description ?? '',
    specDriven: extension.specDriven === true,
    ...(extension.specStage !== undefined && { specStage: extension.specStage }),
  }] : [];
  if (extension.specStage !== undefined && (!blueprints[0]?.specDriven || typeof extension.specStage !== 'string')) {
    throw new Error('factory.yaml: x-blackarc.specStage requires a spec-driven blueprint and a stage ID');
  }
  if (blueprints[0]?.specDriven) {
    const specification = stages.find((stage) => stage.id === (extension.specStage ?? blueprint.start.to));
    if (!specification || specification.parentId || specification.kind !== 'worker' || !specification.gates.some((gate) => !gate.when)) {
      throw new Error('factory.yaml: an OpenSpec workflow requires a top-level specification stage with an unconditional approval gate');
    }
    if (specification.rejectTo) throw new Error('factory.yaml: rejecting the specification must end the run');
    if (extension.specStage !== undefined) {
      const pending = targets(blueprint.start.to);
      const seen = new Set();
      while (pending.length) {
        const id = pending.pop();
        if (id === 'end') throw new Error('factory.yaml: a workflow path bypasses the specification stage');
        if (seen.has(id)) continue;
        seen.add(id);
        if (id === specification.id) continue;
        const stage = blueprint.stages[id];
        pending.push(...targets(stage.to));
        if (stage['x-blackarc']?.rejectTo) pending.push(stage['x-blackarc'].rejectTo);
      }
      if (!seen.has(specification.id)) throw new Error('factory.yaml: the specification stage must be reachable');
    }
  }
  if (governance.requireSpecApproval && !blueprints[0]?.specDriven) {
    throw new Error('factory.yaml: governance requires an OpenSpec workflow with a first-stage approval gate');
  }
  if (!governance.allowAutomaticDelivery && extension.githubDelivery === 'automatic') {
    throw new Error('factory.yaml: governance forbids automatic GitHub delivery');
  }
  const standalone = manifest['x-blackarc']?.standaloneWorkers ?? (blueprint ? [] : workers.map(({ id }) => id));
  if (!Array.isArray(standalone)) throw new Error('factory.yaml: standaloneWorkers must be an array');
  const blueprintIds = new Set(blueprints.map(item => item.id));
  for (const id of standalone) {
    const worker = byWorker.get(id);
    if (!worker || blueprintIds.has(id)) throw new Error(`Invalid standalone worker ${String(id)}`);
    blueprintIds.add(id);
    blueprints.push({
      id, name: worker.name, description: worker.description, conversational: true, start: 'work',
      stages: [{ id: 'work', name: worker.name, kind: 'worker', worker: id, to: 'end', gates: [] }],
    });
  }
  const automations = [];
  for (const entry of await entries('automations')) {
    if (!entry.isDirectory()) continue;
    const file = 'automations/' + entry.name + '/automation.md';
    const text = await read(file);
    const match = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(text);
    if (!match || match.index !== 0) throw new Error(file + ': YAML frontmatter is required');
    const data = parseYaml(match[1], file);
    validate(ajv, 'automation', data, file);
    if (data.extends) throw new Error(file + ': shared automation requires a resolver');
    const rule = data['x-blackarc'] ?? {};
    const lifecycle = normalizeLifecycleHooks(data.triggers ?? [], rule, file);
    const prompt = text.slice(match[0].length).trim();
    const targeted = data.stage ?? data.worker;
    const entryKey = isCanonicalSharedId(entry.name) ? createHash('sha256').update(entry.name).digest('hex').slice(0, 24) : entry.name;
    const blueprintId = rule.blueprintId ?? 'automation-' + entryKey;
    if (!rule.blueprintId) {
      const worker = data.worker ?? foremen[0].id;
      const target = data.stage && stages.find((stage) => stage.id === data.stage);
      if (!byWorker.has(worker) || (data.stage && !target) || blueprints.some(({ id }) => id === blueprintId)) {
        throw new Error(file + ': unknown or conflicting automation target');
      }
      const descendants = new Set(target ? [target.id] : []);
      let count;
      do {
        count = descendants.size;
        for (const stage of stages) if (descendants.has(stage.parentId)) descendants.add(stage.id);
      } while (descendants.size !== count);
      blueprints.push({ id: blueprintId, name: data.displayName ?? entry.name, internal: true,
        start: target?.id ?? 'work', worker: target?.worker ?? worker,
        stages: target ? [{ ...target, parentId: null, to: 'end' }, ...stages.filter((stage) => stage.id !== target.id && descendants.has(stage.id))]
          : [{ id: 'work', worker, name: byWorker.get(worker).name, kind: 'worker', to: 'end', gates: [] }] });
    }
    if (lifecycle.targetFactory && (!lifecycle.hooks.length || !rule.blueprintId ||
        data.triggers.some(({ provider }) => provider !== 'processrig') || rule.eventSource || rule.poll || rule.everyMinutes)) {
      throw new Error(file + ': cross-factory hooks require an explicit workflow and lifecycle triggers only');
    }
    if (targeted && rule.blueprintId) throw new Error(file + ': choose a core target or an extension blueprint');
    if ((!lifecycle.targetFactory && !blueprints.some(({ id }) => id === blueprintId)) || !prompt || prompt.length > 8000) {
      throw new Error(file + ': invalid automation blueprint or prompt');
    }
    if (rule.everyMinutes !== undefined && (!Number.isInteger(rule.everyMinutes) || rule.everyMinutes < 5 || rule.everyMinutes > 10080)) {
      throw new Error(file + ': everyMinutes must be an integer from 5 to 10080');
    }
    const schedules = normalizeSchedules(data.triggers, rule);
    if (new Set(schedules.map(({ id }) => id)).size !== schedules.length) throw new Error(file + ': schedule names must be unique');
    const { source, poll } = normalizePoll(rule);
    const webhookTriggers = (data.triggers ?? []).filter((trigger) =>
      trigger.provider === 'webhook' && (!rule.blueprintId || trigger.filter?.source !== undefined)).map(({ event, filter = {} }) => {
      const { source, ...fields } = filter;
      if (event !== 'received' || !webhooks.some(({ id }) => id === source) ||
          Object.entries(fields).some(([key, value]) => !/^[\w-]+(?:\.[\w-]+){0,7}$/.test(key) ||
            /auth|cookie|token|secret|password/i.test(key) || !['string', 'boolean', 'number'].includes(typeof value))) {
        throw new Error(file + ': webhook triggers require received, filter.source, and scalar payload predicates');
      }
      return { source, fields };
    });
    if ((data.triggers ?? []).some(({ provider }) => !['webhook', 'schedule', 'processrig'].includes(provider)) && !source && !poll && !rule.blueprintId) {
      throw new Error(file + ': configure an event source or tool poll for this trigger provider');
    }
    const baseWorker = byWorker.get(data.worker ?? foremen[0].id);
    const settings = executionSettings(data, baseWorker);
    if (data.runner && !runners.some(({ id }) => id === data.runner)) throw new Error(file + ': unknown runner ' + data.runner);
    const workerOverride = !data.stage && !rule.blueprintId ? {
      model: settings.model, harness: settings.harness, runner: data.runner ?? baseWorker.runner,
      secretNames: data.secrets ?? baseWorker.secretNames,
      mcpServers: data.mcpServers ?? baseWorker.mcpServers,
      requiredRepos: [...(baseWorker.requiredRepos ?? []), ...(data.requiredRepos ?? []).map((reference) => repositories.lookup(reference, file).key)],
    } : undefined;
    automations.push({ id: entry.name, name: data.displayName ?? entry.name, enabled: data.enabled !== false && rule.enabled !== false,
      everyMinutes: rule.everyMinutes, schedules, source, poll, projectId: rule.projectId, blueprintId, prompt, webhookTriggers, workerOverride, ...lifecycle });
  }
  const { scorers, suites } = await loadEvaluation({ manifest, entries, read, parseYaml, isCanonicalSharedId,
    validate: (kind, data, location) => validate(ajv, kind, data, location), workers, blueprints });
  const digest = createHash('sha256')
    .update(JSON.stringify([...files.entries()].sort(([left], [right]) => left.localeCompare(right))))
    .update(imports.length ? JSON.stringify(imports) : '')
    .digest('hex');
  governance.workerPolicies = workers.map(({ id, runner, networkPolicy, secretNames, hooks, tools }) => ({ id, runner, networkPolicy, secretNames, hooks, tools }));
  return { name: manifest.name, version: manifest.schemaVersion, digest, blueprints, workers, skills, tools: toolIds, runnerTools,
    projects, repositories: repositories.entries, composio, mcp, customTools, automations, systemPrompt, governance, runners, webhooks, scorers, suites, imports,
    dynamicWorkers: !blueprint, evaluationDefaults: { model: manifest.scorerDefaults?.model }, githubDelivery: extension.githubDelivery };
}
