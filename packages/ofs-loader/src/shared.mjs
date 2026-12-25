import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { stringify } from 'yaml'
import { openSharedTree, readSharedRegistrations, relativeSharedPath, sourceIdentity } from './shared-git.mjs'
import { renderSharedPrompt, sharedWorkerValidationShape } from './shared-prompts.mjs'

export { readSharedRegistrations }

const kinds = ['workers', 'runners', 'settings', 'blueprints', 'automations', 'scorers', 'routers', 'skills']
const materialKinds = ['workers', 'runners', 'automations', 'scorers']
const markdown = new Map([['workers', 'worker.md'], ['automations', 'automation.md'], ['scorers', 'scorer.md']])
const aliasPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}$/
const fences = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m
const promptParams = Symbol('importedPromptParams')
const importedPrompt = Symbol('importedPrompt')

function object(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function validAlias(value) {
  return typeof value === 'string' && aliasPattern.test(value) && !['warp', 'team'].includes(value.toLowerCase())
}

function validName(value) {
  return typeof value === 'string' && value.length <= 120 && value.trim() === value && value &&
    !/[@/\\:*?\[\]\x00-\x1f\x7f-\x9f]/.test(value) && !['.', '..'].includes(value)
}

export function isCanonicalSharedId(value) {
  if (typeof value !== 'string' || !value.startsWith('@')) return false
  const [alias, name, extra] = value.slice(1).split('/')
  return extra === undefined && validAlias(alias) && Boolean(validName(name))
}

function identify(path) {
  const parts = path.split('/')
  const [kind, name, file] = parts
  if (!kinds.includes(kind)) return null
  if (kind === 'skills') {
    if (parts.length < 3 || parts.at(-1) !== 'SKILL.md') return null
    return { kind, name: parts.slice(1, -1).join('/'), path }
  }
  if (kind === 'blueprints' || markdown.has(kind)) {
    if (parts.length !== 3 || file !== (kind === 'blueprints' ? 'blueprint.yaml' : markdown.get(kind))) return null
    return validName(name) ? { kind, name, path } : null
  }
  if (parts.length !== 2 || !/\.ya?ml$/.test(name)) return null
  const label = name.replace(/\.ya?ml$/, '')
  return validName(label) && (kind !== 'settings' || !/\s/.test(label)) ? { kind, name: label, path } : null
}

function ensureDepth(component, stack) {
  const key = [component.context.source, component.context.commit, component.context.path, component.kind, component.name].join('\0')
  if (stack.includes(key)) throw new Error('Shared component inheritance cycle: ' + component.kind + '/' + component.name)
  if (stack.length >= 16) throw new Error('Shared component inheritance exceeds its depth limit')
  return [...stack, key]
}

function mergeSettings(previous, next) {
  const result = { ...previous, ...next }
  if (Object.hasOwn(next, 'workerDefaults')) delete result.agentDefaults
  if (Object.hasOwn(next, 'agentDefaults')) delete result.workerDefaults
  return result
}

function mergeResource(kind, previous, next) {
  const result = { ...previous, ...next }
  if (kind === 'workers' || kind === 'automations') {
    for (const field of ['model', 'runner', 'networkPolicy']) {
      if (next[field] === null && previous[field] != null) result[field] = previous[field]
    }
    if (next.model != null) delete result.harness
    if (next.harness != null) {
      delete result.model
      const own = next.harness
      const prior = previous.harness ?? {}
      const inherit = own.type == null || own.type === prior.type
      result.harness = { ...(inherit ? prior : {}), ...own }
      if (own.type === null) {
        if (inherit && prior.type !== undefined) result.harness.type = prior.type
        else delete result.harness.type
      }
    }
  }
  if (kind === 'scorers') {
    for (const field of ['workers', 'stages', 'scopeMode']) {
      if (!Object.hasOwn(next, field) && ['workers', 'stages', 'scopeMode'].some((type) => Object.hasOwn(next, type))) delete result[field]
    }
  }
  return result
}

function relativePathFor(kind, id) {
  return markdown.has(kind) ? kind + '/' + id + '/' + markdown.get(kind) : kind + '/' + id + '.yaml'
}

function yamlMarkdown(data, body) {
  return '---\n' + stringify(data) + '---\n' + body + '\n'
}

function matches(kind, term, entry) {
  if (typeof term !== 'string' || term.length > 180 || /[\\:\x00-\x1f]|(?:^|\/)\.\.(?:\/|$)/.test(term)) {
    throw new Error('Invalid shared ' + kind + ' selector')
  }
  if (term === entry.name || term === entry.path || term === entry.skillName) return true
  return /[*?\[]/.test(term) && (posix.matchesGlob(entry.name, term) ||
    (kind === 'skills' && posix.matchesGlob(entry.path, term)))
}

export async function resolveSharedFactory({ manifest, entries, read, validate, parseYaml, registrations = new Map(), pins }) {
  const imports = (await entries('imports')).filter((entry) => /\.ya?ml$/.test(entry.name))
  if (imports.length > 32) throw new Error('Too many shared Factory imports')
  const scopes = new Map()
  const trees = new Map()
  const selected = new Map()
  const explicitlySelected = new Set()
  const virtual = new Map()
  const overlays = new Map()
  const localWorkers = new Map()
  const canonical = new Map()
  const referenced = new Set()
  const defaultCodeForges = manifest.codeForges ?? []

  async function loadScope(source, path, alias) {
    const identity = sourceIdentity(source, defaultCodeForges)
    const prefix = relativeSharedPath(path)
    const identityKey = JSON.stringify([identity.source, identity.ref, prefix])
    const label = alias ?? 'source-' + createHash('sha256').update(identityKey).digest('hex').slice(0, 20)
    const pinned = pins instanceof Map ? pins.get(label) : pins && Object.hasOwn(pins, label) ? pins[label] : undefined
    if (pinned !== undefined && (typeof pinned !== 'string' || !/^[a-f0-9]{40}$/.test(pinned))) {
      throw new Error('Invalid resolved commit pin for shared import ' + label)
    }
    const treeKey = JSON.stringify([identityKey, pinned])
    if (!trees.has(treeKey)) {
      if (trees.size >= 48) throw new Error('Too many shared component sources')
      trees.set(treeKey, openSharedTree(registrations, identity.source, pinned ?? identity.ref, prefix))
    }
    const tree = await trees.get(treeKey)
    if (scopes.has(label)) {
      const existing = scopes.get(label)
      if (existing.tree !== tree) throw new Error('Duplicate shared import alias: ' + label)
      return existing
    }
    const scope = { ...tree, tree, ref: identity.ref, alias: label, declared: Boolean(alias), components: new Map() }
    scopes.set(label, scope)
    for (const path of tree.files.keys()) {
      const item = identify(path)
      if (!item) continue
      const key = item.kind + '/' + item.name
      if (scope.components.has(key)) throw new Error('Duplicate shared component: ' + key)
      const id = '@' + label + '/' + item.name
      const fullPath = prefix ? prefix + '/' + path : path
      const component = { ...item, id, key, context: scope, sourcePath: fullPath, status: 'selected' }
      scope.components.set(key, component)
      if (item.kind !== 'skills') canonical.set(item.kind + ':' + id, component)
    }
    return scope
  }

  function add(component, explicit = false) {
    const { kind, id } = component
    if (kind === 'routers') throw new Error('Shared model routers are not supported by this runtime')
    const key = kind + ':' + id
    selected.set(key, component)
    if (explicit) explicitlySelected.add(key)
  }

  for (const entry of imports) {
    const alias = entry.name.replace(/\.ya?ml$/, '')
    const location = 'imports/' + entry.name
    if (!entry.isFile() || !validAlias(alias) || scopes.has(alias)) throw new Error(location + ': invalid or duplicate import alias')
    const data = parseYaml(await read(location), location)
    validate('import', data, location)
    const scope = await loadScope(data.source, data.path, alias)
    const exportPath = 'warp-factory-component-exports.yaml'
    let bundles = {}
    if (scope.files.has(exportPath)) {
      const exports = parseYaml(await scope.read(exportPath), alias + '/' + exportPath)
      validate('component-exports', exports, alias + '/' + exportPath)
      bundles = exports.bundles ?? {}
    }
    for (const name of data.bundles ?? []) if (!Object.hasOwn(bundles, name)) throw new Error(location + ': unknown bundle ' + name)
    for (const kind of kinds) {
      const included = [...(data[kind]?.include ?? []), ...(data.bundles ?? []).flatMap((name) => bundles[name][kind] ?? [])]
      if (!included.length) continue
      const candidates = [...scope.components.values()].filter((item) => item.kind === kind)
      if (kind === 'skills') {
        for (const item of candidates) {
          const header = fences.exec(await scope.read(item.path))
          if (header?.index === 0) item.skillName = parseYaml(header[1], item.sourcePath)?.name
        }
      }
      const wanted = new Set()
      for (const term of included) {
        const found = candidates.filter((item) => matches(kind, term, item))
        if (!found.length) throw new Error(location + ': ' + kind + ' selector matched no component: ' + term)
        for (const item of found) wanted.add(item)
      }
      for (const item of wanted) {
        if (!(data[kind]?.exclude ?? []).some((term) => matches(kind, term, item))) add(item, true)
      }
    }
  }

  function localReference(kind, ref) {
    if (typeof ref !== 'string' || !isCanonicalSharedId('@' + ref)) {
      throw new Error('Unsupported or invalid shared ' + kind + ' reference')
    }
    const key = kind + ':@' + ref
    if (!explicitlySelected.has(key)) throw new Error('Shared ' + kind + ' reference is not selected: ' + ref)
    return selected.get(key)
  }

  async function componentRef(kind, ref, context) {
    if (!context) return localReference(kind, ref)
    let scope = context
    let name = ref
    if (object(ref)) {
      scope = await loadScope(ref.source, ref.path)
      name = ref.name
    }
    if (!validName(name)) throw new Error('Invalid same-source or cross-source ' + kind + ' reference')
    const component = scope.components.get(kind + '/' + name)
    if (!component) throw new Error('Shared ' + kind + ' component not found: ' + name)
    add(component)
    return component
  }

  function namespaced(kind, ref, context) {
    if (ref == null) return ref
    if (typeof ref !== 'string') throw new Error('Invalid ' + kind + ' name')
    if (isCanonicalSharedId(ref)) return ref
    if (!context && !ref.includes('/')) return ref
    if (!context) return localReference(kind, ref).id
    if (!validName(ref)) throw new Error('Invalid same-source ' + kind + ' name')
    const component = context.components.get(kind + '/' + ref)
    if (!component) throw new Error('Shared ' + kind + ' component not found: ' + ref)
    add(component)
    return component.id
  }

  async function parsedComponent(component) {
    const { kind, path, context, sourcePath } = component
    const text = await context.read(path)
    if (!markdown.has(kind)) return { data: parseYaml(text, sourcePath), body: '' }
    const header = fences.exec(text)
    if (header?.index !== 0) throw new Error(sourcePath + ': YAML frontmatter is required')
    return { data: parseYaml(header[1], sourcePath) ?? {}, body: text.slice(header[0].length).trim() }
  }

  function validateResource(kind, data, location, inShared) {
    const key = kind === 'settings' ? kind : kind.slice(0, -1)
    let shape = data
    // The resource schemas describe consuming references, while shared files may name a same-source parent.
    if (inShared && kind !== 'settings' && typeof data.extends === 'string' && !data.extends.includes('/')) {
      shape = { ...data, extends: 'source/' + data.extends }
    }
    validate(key, kind === 'workers' ? sharedWorkerValidationShape(shape) : shape, location)
  }

  async function resolveResource(kind, authored, context, location, stack, implicit = null) {
    if (!object(authored.data)) throw new Error(location + ': expected an object')
    const { extends: parent, params, ...configured } = authored.data
    if (!implicit || parent !== undefined) validateResource(kind, authored.data, location, context)
    const parentRefs = parent === undefined ? [] : kind === 'settings' && Array.isArray(parent) ? parent : [parent]
    if (implicit && parentRefs.length && (await componentRef(kind, parentRefs[0], context)).id !== implicit.id) {
      throw new Error(location + ': a direct override may extend only its own shared component')
    }
    const parents = implicit ? [implicit] : await Promise.all(parentRefs.map((ref) => componentRef(kind, ref, context)))
    let effective = {}
    let prompt = ''
    let promptValues = {}
    let origins = new Set()
    let resources = []
    for (const component of parents) {
      const previous = await resolveResource(kind, await parsedComponent(component), component.context, component.sourcePath, ensureDepth(component, stack))
      effective = kind === 'settings' ? mergeSettings(effective, previous.data) : mergeResource(kind, effective, previous.data)
      prompt = previous.prompt || prompt
      promptValues = { ...promptValues, ...previous.params }
      origins = new Set([...origins, ...previous.origins, component.id])
      resources = [...resources, ...previous.resources, component]
      if (component.status === 'selected') component.status = 'extended'
    }
    if (context && kind === 'settings' && Object.hasOwn(configured, 'x-blackarc')) {
      throw new Error(location + ': runtime grants belong in consuming Factory settings')
    }
    if (['workers', 'automations'].includes(kind)) {
      if (configured.runner != null) configured.runner = namespaced('runners', configured.runner, context)
      if (kind === 'automations' && configured.worker) configured.worker = namespaced('workers', configured.worker, context)
    }
    if (kind === 'settings') {
      for (const field of ['workerDefaults', 'agentDefaults', 'scorerDefaults']) {
        if (configured[field]?.runner != null) configured[field] = {
          ...configured[field], runner: namespaced('runners', configured[field].runner, context),
        }
      }
    }
    if (kind === 'scorers' && configured.workers) configured.workers = configured.workers.map((name) => namespaced('workers', name, context))
    if (kind === 'workers' && parents.length) {
      promptValues = { ...promptValues, ...params }
      if (authored.body) promptValues.additional_instructions = { text: authored.body }
    } else if (authored.body) prompt = authored.body
    effective = kind === 'settings' ? mergeSettings(effective, configured) : mergeResource(kind, effective, configured)
    return { data: effective, prompt, params: promptValues, origins, resources, render: Boolean(context || parents.length) }
  }

  async function authoredResource(kind, path) {
    const text = await read(path)
    if (!markdown.has(kind)) return { data: parseYaml(text, path) ?? {}, body: '' }
    const header = fences.exec(text)
    if (header?.index !== 0) throw new Error(path + ': YAML frontmatter is required')
    return { data: parseYaml(header[1], path) ?? {}, body: text.slice(header[0].length).trim() }
  }

  function noteResource(kind, resolved) {
    if (['workers', 'automations'].includes(kind) && isCanonicalSharedId(resolved.data.runner)) {
      referenced.add('runners:' + resolved.data.runner)
    }
    if (kind === 'automations' && isCanonicalSharedId(resolved.data.worker)) referenced.add('workers:' + resolved.data.worker)
    if (kind === 'scorers') for (const worker of resolved.data.workers ?? []) {
      if (isCanonicalSharedId(worker)) referenced.add('workers:' + worker)
    }
  }

  function install(kind, id, path, resolved) {
    validateResource(kind, resolved.data, path, null)
    const prompt = kind === 'workers' && resolved.render ? renderSharedPrompt(resolved.prompt, resolved.params) : resolved.prompt
    const body = markdown.has(kind) ? yamlMarkdown(resolved.data, prompt) : stringify(resolved.data)
    virtual.set(path, body)
    noteResource(kind, resolved)
    if (kind === 'workers' && resolved.resources.length) localWorkers.set(id, resolved)
  }

  async function gatherLocal(kind) {
    const gathered = []
    const found = await entries(kind)
    for (const entry of found) {
      if (entry.name.startsWith('@') && entry.isDirectory()) {
        const alias = entry.name.slice(1)
        for (const child of await entries(kind + '/' + entry.name)) {
          const name = markdown.has(kind) ? child.name : child.name.replace(/\.ya?ml$/, '')
          if (markdown.has(kind) ? !child.isDirectory() : !child.isFile() || !/\.ya?ml$/.test(child.name)) continue
          const id = '@' + alias + '/' + name
          const key = kind + ':' + id
          if (!explicitlySelected.has(key)) throw new Error('Direct override targets an unselected shared component: ' + id)
          const component = selected.get(key)
          const path = markdown.has(kind) ? relativePathFor(kind, id) : kind + '/' + entry.name + '/' + child.name
          gathered.push({ id, path, component })
        }
      } else if (markdown.has(kind) ? entry.isDirectory() : entry.isFile() && /\.ya?ml$/.test(entry.name)) {
        gathered.push({ id: markdown.has(kind) ? entry.name : entry.name.replace(/\.ya?ml$/, ''),
          path: markdown.has(kind) ? relativePathFor(kind, entry.name) : kind + '/' + entry.name })
      }
    }
    return gathered
  }

  let effective = {}
  for (const parent of manifest.extends === undefined ? [] : Array.isArray(manifest.extends) ? manifest.extends : [manifest.extends]) {
    const component = localReference('settings', parent)
    const base = await resolveResource('settings', await parsedComponent(component), component.context, component.sourcePath, ensureDepth(component, []))
    effective = mergeSettings(effective, base.data)
    component.status = 'extended'
  }
  const { extends: settingsParents, ...local } = manifest
  effective = mergeSettings(effective, local)
  for (const field of ['workerDefaults', 'agentDefaults', 'scorerDefaults']) {
    if (effective[field]?.runner != null) {
      const runner = namespaced('runners', effective[field].runner, null)
      effective[field] = { ...effective[field], runner }
      if (isCanonicalSharedId(runner)) referenced.add('runners:' + runner)
    }
  }

  for (const kind of materialKinds) {
    for (const { id, path, component } of await gatherLocal(kind)) {
      const authored = await authoredResource(kind, path)
      if (!component && authored.data.extends === undefined && !scopes.size) continue
      const resolved = await resolveResource(kind, authored, null, path, [], component)
      if (component) {
        if (overlays.has(kind + ':' + id)) throw new Error(path + ': duplicate direct override')
        component.status = 'overridden'
        overlays.set(kind + ':' + id, path)
        install(kind, id, path, resolved)
      } else {
        install(kind, id, path, resolved)
      }
    }
  }

  async function expandGraph(graph, context, directory, stack = [], depth = 0) {
    if (!object(graph) || depth > 16) throw new Error('Invalid shared blueprint graph or unsupported nesting depth')
    if (graph.extends !== undefined) {
      if (['worker', 'stages', 'start', 'prompt'].some((field) => Object.hasOwn(graph, field))) {
        throw new Error('An imported blueprint scope cannot redefine its graph')
      }
      const component = await componentRef('blueprints', graph.extends, context)
      const authored = (await parsedComponent(component)).data
      const base = await expandGraph(authored, component.context, posix.dirname(component.path), ensureDepth(component, stack), depth + 1)
      const { extends: baseRef, params, staffing, workers, gateOverrides, ...fields } = graph
      const updated = { ...base, ...fields }
      customize(updated, { params, staffing, workers, gateOverrides }, context)
      component.status = 'extended'
      return updated
    }

    const result = { ...graph, worker: namespaced('workers', graph.worker, context) }
    if (graph.stages !== undefined) {
      if (!object(graph.stages) || Object.keys(graph.stages).length > 120) throw new Error('Invalid shared blueprint stage mapping')
      result.stages = Object.fromEntries(await Promise.all(Object.entries(graph.stages).map(async ([name, stage]) =>
        [name, await expandGraph(stage, context, directory, stack, depth + 1)])))
    } else if (context && graph.prompt !== undefined) {
      result.prompt = typeof graph.prompt === 'string'
        ? graph.prompt
        : await context.read(directory + '/' + relativeSharedPath(graph.prompt.file))
      result[importedPrompt] = true
    }
    return result
  }

  function customize(root, changes, context) {
    const stages = new Map()
    function visit(scope) {
      for (const [id, stage] of Object.entries(scope.stages ?? {})) {
        if (stages.has(id)) throw new Error('Duplicate stage from shared blueprint: ' + id)
        stages.set(id, stage)
        visit(stage)
      }
    }
    visit(root)
    for (const [id, params] of Object.entries(changes.params ?? {})) {
      const stage = stages.get(id)
      if (!stage?.[importedPrompt] || !object(params)) throw new Error('Unknown imported leaf prompt: ' + id)
      stage[promptParams] = { ...stage[promptParams], ...params }
    }
    const scopeByName = (id) => id === 'foreman' ? root : stages.get(id)
    for (const [id, ref] of Object.entries(changes.staffing ?? {})) {
      const stage = scopeByName(id)
      if (!stage) throw new Error('Unknown blueprint staffing stage: ' + id)
      stage.worker = namespaced('workers', ref, context)
    }
    for (const [match, replacement] of Object.entries(changes.workers ?? {})) {
      const assigned = [root, ...stages.values()].filter(({ worker }) => {
        const component = canonical.get('workers:' + worker)
        return component && (component.name === match || component.id === '@' + match)
      })
      if (!assigned.length) throw new Error('Unknown shared worker replacement: ' + match)
      const inherited = localWorkers.get(replacement)?.origins
      if (!inherited || assigned.some(({ worker }) => !inherited.has(worker))) {
        throw new Error('A blueprint worker replacement must extend the selected shared worker: ' + match)
      }
      for (const stage of assigned) stage.worker = replacement
    }
    for (const [id, gates] of Object.entries(changes.gateOverrides ?? {})) {
      const stage = stages.get(id)
      if (!stage || !object(gates)) throw new Error('Unknown blueprint gate stage: ' + id)
      const patched = { ...stage.gates }
      for (const [name, patch] of Object.entries(gates)) {
        if (patch === null) {
          if (!Object.hasOwn(patched, name)) throw new Error('Unknown blueprint gate: ' + name)
          delete patched[name]
        } else {
          const next = { ...patched[name], ...patch }
          if (!next.prompt?.trim() || !next.outputs?.trim()) throw new Error('A new gate requires a prompt and outputs')
          if (!next.when?.trim()) delete next.when
          patched[name] = next
        }
      }
      if (Object.keys(patched).length) stage.gates = patched
      else delete stage.gates
    }
  }

  function finalizeGraph(scope) {
    if (isCanonicalSharedId(scope.worker)) referenced.add('workers:' + scope.worker)
    if (scope[importedPrompt]) scope.prompt = renderSharedPrompt(scope.prompt, scope[promptParams])
    delete scope[importedPrompt]
    delete scope[promptParams]
    for (const stage of Object.values(scope.stages ?? {})) finalizeGraph(stage)
  }

  if (effective.blueprint) {
    effective.blueprint = await expandGraph(effective.blueprint, null, '')
    finalizeGraph(effective.blueprint)
  }
  const effectiveExtension = effective['x-blackarc']
  if (Array.isArray(effectiveExtension?.standaloneWorkers)) {
    const workers = effectiveExtension.standaloneWorkers.map((id) => namespaced('workers', id, null))
    workers.filter(isCanonicalSharedId).forEach((id) => referenced.add('workers:' + id))
    effective['x-blackarc'] = { ...effectiveExtension, standaloneWorkers: workers }
  }

  const prepared = new Map()
  for (const [key, component] of selected) {
    if (!materialKinds.includes(component.kind) || overlays.has(key)) continue
    const raw = await parsedComponent(component)
    const resolved = await resolveResource(component.kind, raw, component.context, component.sourcePath, ensureDepth(component, []))
    if (component.kind === 'workers') resolved.resources.push(component)
    prepared.set(key, resolved)
  }

  function workerResources(id, components) {
    for (const component of components) {
      const sourceDir = posix.dirname(component.path) + '/'
      for (const path of component.context.files.keys()) {
        if (!path.startsWith(sourceDir)) continue
        const rest = path.slice(sourceDir.length)
        if (!/^skills\/(?:[a-zA-Z0-9_-]+\/)+SKILL\.md$/.test(rest) && !/^tools\/[a-zA-Z0-9_-]+\.md$/.test(rest)) continue
        const virtualPath = 'workers/' + id + '/' + rest
        if (!virtual.has(virtualPath)) virtual.set(virtualPath, () => component.context.read(path))
      }
    }
  }

  const installed = new Set()
  let count
  do {
    count = installed.size
    for (const [key, resolved] of prepared) {
      const component = selected.get(key)
      if (installed.has(key) || (component.status === 'extended' && !referenced.has(key))) continue
      install(component.kind, component.id, relativePathFor(component.kind, component.id), resolved)
      installed.add(key)
      component.status = 'materialized'
    }
  } while (installed.size !== count)

  for (const [id, resolved] of localWorkers) workerResources(id, [...resolved.resources].reverse())

  for (const component of selected.values()) {
    if (component.kind !== 'skills') continue
    const suffix = createHash('sha256').update(component.id).digest('hex').slice(0, 16)
    virtual.set('skills/shared-' + suffix + '/SKILL.md', () => component.context.read(component.path))
    component.status = 'materialized'
  }

  const provenance = [...scopes.values()].map(({ alias, source, ref, commit, path, declared }) => ({
    alias, source, ref, commit, path, declared,
    components: [...selected.values()].filter((item) => item.context.alias === alias).map((item) => ({
      kind: item.kind, name: item.skillName ?? item.name, id: item.id, sourcePath: item.sourcePath,
      status: item.status, ...(overlays.has(item.kind + ':' + item.id) ? { overridePath: overlays.get(item.kind + ':' + item.id) } : {}),
    })),
  }))

  async function visibleEntries(folder) {
    const original = await entries(folder)
    const resourceRoot = materialKinds.includes(folder)
    const merged = new Map(original.filter((entry) => !resourceRoot || !entry.name.startsWith('@')).map((entry) => [entry.name, entry]))
    const prefix = folder + '/'
    for (const path of virtual.keys()) {
      if (!path.startsWith(prefix)) continue
      const rest = path.slice(prefix.length)
      const parts = rest.split('/')
      const imported = resourceRoot && parts[0].startsWith('@')
      const size = imported ? 2 : 1
      const name = parts.slice(0, size).join('/')
      if (!merged.has(name)) merged.set(name, {
        name, isDirectory: () => parts.length > size, isFile: () => parts.length === size,
      })
    }
    return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  async function visibleRead(path) {
    // Consuming Factory sidecar files take precedence over inherited sidecars.
    if (/^workers\/.+\/(skills|tools)\//.test(path)) {
      try { return await read(path) } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    const generated = virtual.get(path)
    return typeof generated === 'function' ? generated() : virtual.has(path) ? generated : read(path)
  }

  return { manifest: effective, entries: visibleEntries, read: visibleRead, provenance }
}
