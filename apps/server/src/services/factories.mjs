import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { loadFactory } from '../../../../packages/ofs-loader/src/index.mjs'
import { factorySourceFolders, isFactorySourcePath } from '../../../../packages/ofs-loader/src/source-paths.mjs'
import { parse, parseDocument, stringify } from 'yaml'
import { HttpError } from './threads.mjs'

const idPattern = /^[a-z][a-z0-9-]{0,39}$/
const revisionFor = (files, pins) => createHash('sha256')
  .update(JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))))
  .update(Object.keys(pins).length ? JSON.stringify(pins) : '').digest('hex')

async function readSources(directory, subdirectory = '') {
  const files = {}
  for (const entry of await readdir(join(directory, subdirectory), { withFileTypes: true })) {
    const path = subdirectory ? subdirectory + '/' + entry.name : entry.name
    if (entry.isDirectory() && factorySourceFolders.has(path.split('/', 1)[0])) {
      Object.assign(files, await readSources(directory, path))
    } else if (entry.isFile() && isFactorySourcePath(path)) {
      files[path] = await readFile(join(directory, path), 'utf8')
    }
  }
  return files
}

function checkFiles(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files) || typeof files['factory.yaml'] !== 'string') {
    throw new HttpError(400, 'Factory source must include factory.yaml')
  }
  const entries = Object.entries(files)
  if (entries.length > 120 || entries.some(([path, text]) => !isFactorySourcePath(path) || typeof text !== 'string' || Buffer.byteLength(text) > 40_000)) {
    throw new HttpError(400, 'Use supported factory paths with up to 120 text files of 40,000 bytes each')
  }
  if (Buffer.byteLength(JSON.stringify(files)) > 512_000) throw new HttpError(413, 'The factory source exceeds 512 KB')
}

const domains = {
  software: null,
  "coding-workflow": null,
  "service-intake": null,
  "v-model": null,
  aldc: null,
  quoting: null,
  finance: ['Analysis workflow', 'analyze financial information', 'Identify the requested analyses, period, units, evidence and calculation assumptions.',
    'Analyze the supplied data. Reconcile totals, show calculations, and cite supporting inputs and uncertainties.'],
  engineering: ['Engineering workflow', 'review an engineering request', 'Identify functional requirements, interfaces, constraints and acceptance criteria.',
    'Develop the engineering analysis or design from the approved brief. Record assumptions, verification and open decisions.'],
  general: ['Work workflow', 'complete a request', 'Clarify the intended result, constraints, evidence and acceptance criteria.',
    'Produce the approved deliverable and report checks against the acceptance criteria.'],
}

function starter(template, name, base) {
  if (!Object.hasOwn(domains, template)) throw new HttpError(400, 'Unknown factory template')
  const files = { ...base }
  const yaml = parse(files['factory.yaml'])
  yaml.name = name
  const domain = domains[template]
  if (domain) {
    const [label, description, design, implement] = domain
    yaml.description = 'Plan, approve, ' + description + ', and document the result.'
    yaml['x-blackarc'].specDriven = false
    yaml['x-blackarc'].blueprintName = label
    const stages = yaml.blueprint.stages
    Object.assign(stages.research, { displayName: 'Define the work', prompt: design, outputs: 'Reviewable brief and acceptance criteria.' })
    stages.research.gates['implementation-approval'].prompt = 'Approve this brief and start work?'
    Object.assign(stages.implement, { displayName: 'Produce the deliverable', prompt: implement, outputs: 'Save the requested files under deliverables/ and report verification evidence.' })
    Object.assign(stages.document, { displayName: 'Prepare the handoff', prompt: 'Write the final handoff based on work and evidence.' })
    if (template === 'engineering') {
      stages.implement = {
        displayName: 'Engineering scope', worker: 'rivet', start: { to: 'develop' }, to: 'document',
        stages: {
          develop: { ...stages.implement, displayName: 'Develop the design', to: 'assess' },
          assess: {
            displayName: 'Assess the design', worker: 'rivet',
            prompt: 'Check the design against the brief. Identify blocking issues and explicitly state whether the design is ready.',
            outputs: 'Verification evidence and a readiness decision.',
            to: [
              { stage: 'end', when: 'The design satisfies the acceptance criteria and has no blocking issues.' },
              { stage: 'develop', when: 'The design needs revisions before handoff.' },
            ],
          },
        },
      }
    }
  }
  if (['v-model', 'aldc'].includes(template)) {
    const vModel = template === 'v-model'
    yaml.description = vModel ? 'Pair requirements and design with verification and acceptance.'
      : 'Explore, specify, implement, review, and record what the next run should learn.'
    yaml['x-blackarc'].blueprintName = vModel ? 'V-model development' : 'Agentic development lifecycle'
    const stage = (displayName, worker, prompt, to) => ({ displayName, worker, prompt, to })
    const approval = (prompt, outputs) => ({ 'operator-review': { prompt, outputs } })
    const entry = yaml.blueprint.stages.research
    entry.to = vModel ? 'system-design' : 'deepen'
    entry.displayName = vModel ? 'Requirements and acceptance criteria' : 'Explore and specify'
    entry.prompt = vModel ? 'Capture requirements with stable IDs and define acceptance checks for each requirement.'
      : 'Brainstorm, compare approaches, and specify acceptance criteria. Record alternatives and open decisions.'
    yaml.blueprint.stages = vModel ? {
      research: entry,
      'system-design': stage('System and component design', 'plumb', 'Map approved requirements to components, interfaces, and verification checks.', 'implement'),
      implement: stage('Implementation', 'rivet', 'Build the approved design and record changes and test evidence.', 'verification'),
      verification: {
        displayName: 'Parallel verification', worker: 'reviewer', start: { to: 'component-checks' }, to: 'validate',
        'x-blackarc': { parallel: true }, stages: {
          'component-checks': stage('Component verification', 'reviewer', 'Check components against their approved design and report actual verification evidence.', 'end'),
          'system-checks': stage('System verification', 'reviewer', 'Check interfaces and integration behavior against the approved requirements.', 'end'),
        },
      },
      validate: { ...stage('Acceptance validation', 'reviewer', 'Trace requirements to verification evidence. Flag gaps requiring human review.', 'handoff'),
        gates: approval('Does the evidence satisfy the acceptance criteria?', 'Accept the result or reject it with reasons.') },
      handoff: stage('Handoff', 'folio', 'Write the requirements-to-evidence handoff under deliverables/.', 'end'),
    } : {
      research: entry,
      deepen: stage('Deepen the plan', 'plumb', 'Inspect dependencies, edge cases, and affected interfaces. Keep the approved scope as the source of truth.', 'implement'),
      implement: stage('Implement and verify', 'rivet', 'Implement the approved change and record checks and results.', 'review'),
      review: {
        ...stage('Independent review', 'reviewer', 'Review the result against the approved criteria. Clearly say whether it is ready or requires revision.', [
          { stage: 'handoff', when: 'Evidence supports the approved criteria and no blocking issues remain.' },
          { stage: 'implement', when: 'The reviewer identifies a blocking issue that can be fixed within the approved scope.' },
        ]),
      },
      handoff: { ...stage('Prepare release handoff', 'folio', 'Write documentation, release notes and any requested version changes.', 'learn'),
        gates: approval('Approve the reviewed deliverables for handoff?', 'Approve the deliverables or reject with feedback.') },
      learn: stage('Record lessons', 'folio', 'Write reusable lessons, remaining risks, and proposed improvements under deliverables/.', 'end'),
    }
    files['workers/reviewer/worker.md'] = [
      '---', 'workerRole: custom', 'description: Independently reviews work against acceptance criteria.',
      'x-blackarc:', '  displayName: Reviewer', '  tools: [list_files, read_file, verify]', '---', '',
      'Review the work without editing. Separate checks that actually ran from claims or missing evidence.', '',
    ].join('\n')
  }
  files['factory.yaml'] = stringify(yaml)
  return files
}

export async function openFactories(dataDir, configuredDirectory, starterDirectory, sharedSources, codingTemplateDirectory) {
  const directory = join(dataDir, 'factories')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const builtIn = await loadFactory(configuredDirectory, { sharedSources })
  const base = await readSources(starterDirectory)
  const quoting = await readSources(join(starterDirectory, '../examples/quoting'))
  const serviceIntake = await readSources(join(starterDirectory, '../examples/service-intake'))
  const coding = codingTemplateDirectory ? await readSources(codingTemplateDirectory) : null
  const entries = new Map([['default', { definition: builtIn, directory: configuredDirectory, revision: builtIn.digest, editable: false }]])
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !idPattern.test(entry.name)) continue
    const path = join(directory, entry.name)
    const revision = await readFile(join(path, 'HEAD'), 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!revision) continue
    if (!/^[a-f0-9]{64}$/.test(revision)) throw new Error('Invalid factory revision for ' + entry.name)
    const source = join(path, 'revisions', revision)
    const pins = await readFile(join(source, '.ofs-import-lock.json'), 'utf8').then(JSON.parse, (error) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    entries.set(entry.name, { definition: await loadFactory(source, { sharedSources, pins }), directory: source, revision, editable: true })
  }
  const updating = new Set()

  function get(id = 'default') {
    const entry = entries.get(id)
    if (!entry) throw new HttpError(404, 'Factory not found')
    return entry
  }

  async function source(id) {
    const { directory, revision, editable } = get(id)
    return { files: await readSources(directory), revision, editable }
  }

  async function persist(id, files) {
    const path = join(directory, id)
    const revisions = join(path, 'revisions')
    await mkdir(revisions, { recursive: true, mode: 0o700 })
    const pending = await mkdtemp(join(path, '.source-'))
    const candidate = join(pending, 'candidate')
    try {
      for (const [name, text] of Object.entries(files)) {
        const target = join(candidate, name)
        await mkdir(dirname(target), { recursive: true, mode: 0o700 })
        await writeFile(target, text, { mode: 0o600 })
      }
      let definition
      try { definition = await loadFactory(candidate, { sharedSources }) }
      catch (error) { throw new HttpError(422, error.message.replaceAll(candidate + '/', '')) }
      const pins = Object.fromEntries(definition.imports.map(({ alias, commit }) => [alias, commit]).sort(([a], [b]) => a.localeCompare(b)))
      const revision = revisionFor(files, pins)
      if (Object.keys(pins).length) {
        await writeFile(join(candidate, '.ofs-import-lock.json'), JSON.stringify(pins), { mode: 0o600 })
      }
      const saved = join(revisions, revision)
      await rename(candidate, saved).catch((error) => {
        if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error
      })
      const head = join(pending, 'HEAD')
      await writeFile(head, revision, { mode: 0o600 })
      await rename(head, join(path, 'HEAD'))
      entries.set(id, { definition, directory: saved, revision, editable: true })
      return { files, revision, editable: true }
    } finally {
      await rm(pending, { recursive: true, force: true })
    }
  }

  async function create({ id, name, template, files }) {
    if (typeof id !== 'string' || !idPattern.test(id)) throw new HttpError(400, 'Use a factory ID like customer-quoting')
    if (entries.has(id) || updating.has(id)) throw new HttpError(409, 'This factory ID already exists')
    if (files === undefined) {
      if (typeof name !== 'string' || !name.trim() || name.length > 120) throw new HttpError(400, 'Name must contain 1 to 120 characters')
      if (template === 'coding-workflow' && !coding) throw new HttpError(400, 'No local coding workflow template is configured')
      const sourceTemplate = { 'coding-workflow': coding, quoting, 'service-intake': serviceIntake }[template] ?? base
      files = starter(template, name.trim(), sourceTemplate)
    } else {
      checkFiles(files)
    }
    updating.add(id)
    try {
      await persist(id, files)
      return { id, name: get(id).definition.name }
    } finally { updating.delete(id) }
  }

  async function update(id, { files, revision }) {
    const entry = get(id)
    if (!entry.editable) throw new HttpError(403, 'This factory is managed on disk. Create an editable factory to make changes in Studio.')
    if (revision !== entry.revision || updating.has(id)) throw new HttpError(409, 'Factory source changed. Reload before saving.')
    checkFiles(files)
    updating.add(id)
    try { return await persist(id, files) }
    finally { updating.delete(id) }
  }

  async function assignModel(id, { workerId, providerId, model, revision }) {
    const { definition } = get(id)
    if (!definition.workers.some(({ id }) => id === workerId)) throw new HttpError(404, 'Worker not found')
    const { files } = await source(id)
    const path = 'workers/' + workerId + '/worker.md'
    const document = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(files[path])
    if (!document || document.index !== 0) throw new HttpError(422, 'Worker YAML frontmatter is missing')
    const frontmatter = parseDocument(document[1])
    const binding = providerId + ':' + model
    if (frontmatter.hasIn(['x-blackarc', 'provider'])) frontmatter.deleteIn(['x-blackarc', 'provider'])
    if (frontmatter.has('harness')) frontmatter.setIn(['harness', 'model'], binding)
    else frontmatter.set('model', binding)
    files[path] = '---\n' + frontmatter.toString() + '---\n' + files[path].slice(document[0].length)
    return { revision: (await update(id, { files, revision })).revision }
  }

  async function saveAutomation(id, automationId, body) {
    const { files } = await source(id)
    const path = 'automations/' + automationId + '/automation.md'
    const hook = body.hook
    const webhook = body.webhookSource
    if (webhook !== undefined && (hook || body.source || body.poll ||
        !get(id).definition.webhooks.some(({ id }) => id === webhook))) {
      throw new HttpError(400, 'Choose a webhook defined in this factory')
    }
    if (hook && (typeof hook !== 'object' || Array.isArray(hook))) throw new HttpError(400, 'Provide a lifecycle hook')
    if (hook && Boolean(files[path]) !== (body.replace === true)) throw new HttpError(409, 'The hook source already exists or has been removed')
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 120 ||
        typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 8000 ||
        (!hook && !webhook && (typeof body.cron !== 'string' || !body.cron.trim() || body.cron.length > 120))) {
      throw new HttpError(400, 'Provide a name, a trigger and worker instructions')
    }
    if (hook) {
      const destination = get(hook.targetFactory || id)
      if (!destination.definition.blueprints.some(({ id, internal }) => id === body.blueprintId && !internal)) {
        throw new HttpError(400, 'Choose an available target workflow or worker')
      }
    }
    const extension = {
      enabled: body.enabled === true, blueprintId: body.blueprintId || 'coding-workflow',
      ...(!hook && !webhook && { timezone: body.timezone || 'UTC' }),
      ...(hook?.targetFactory && hook.targetFactory !== id && { targetFactory: hook.targetFactory }),
      ...(hook?.waitForCompletion && { waitForCompletion: true }),
      ...(hook?.includeOutput && { includeOutput: true }),
      ...(body.projectId && { projectId: body.projectId }),
      ...(body.source && { eventSource: body.source }),
      ...(body.poll && { poll: body.poll }),
    }
    const frontmatter = {
      displayName: body.name.trim(),
      triggers: hook ? [{ provider: 'processrig', event: hook.event, filter: hook.filter ?? {} }]
        : webhook ? [{ provider: 'webhook', event: 'received', filter: { source: webhook } }]
          : [{ provider: 'schedule', event: 'cron_fired', schedule: { cron: body.cron.trim() } }],
      'x-blackarc': extension,
    }
    if (hook && files[path]) {
      const existing = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(files[path])
      const existingMetadata = existing && parse(existing[1])
      if (existingMetadata?.triggers?.length !== 1 || existingMetadata.triggers[0].provider !== 'processrig' ||
          Object.keys(existingMetadata).some((key) => !['displayName', 'triggers', 'enabled', 'x-blackarc'].includes(key)) ||
          Object.keys(existingMetadata['x-blackarc'] ?? {}).some((key) =>
            !['enabled', 'blueprintId', 'targetFactory', 'waitForCompletion', 'includeOutput', 'projectId'].includes(key))) {
        throw new HttpError(422, 'Edit this hook in Studio to preserve its source settings')
      }
    }
    files[path] = '---\n' + stringify(frontmatter) + '---\n\n' + body.prompt.trim() + '\n'
    return { revision: (await update(id, { files, revision: body.revision })).revision }
  }

  async function saveMcp(id, bindings, revision) {
    const { files } = await source(id)
    const document = parseDocument(files['factory.yaml'])
    document.setIn(['x-blackarc', 'mcp'], bindings)
    files['factory.yaml'] = document.toString()
    return { revision: (await update(id, { files, revision })).revision }
  }

  async function updateAutomation(id, automationId, { enabled, revision, cron, timezone }) {
    const timing = cron !== undefined || timezone !== undefined
    if (timing ? typeof cron !== 'string' || !cron.trim() || cron.length > 120 || typeof timezone !== 'string'
      : typeof enabled !== 'boolean') throw new HttpError(400, 'Provide a valid schedule timing or enabled flag')
    const { files } = await source(id)
    const path = 'automations/' + automationId + '/automation.md'
    const sourceText = files[path]
    const match = typeof sourceText === 'string' && /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(sourceText)
    if (!match || match.index !== 0) throw new HttpError(404, 'Automation source not found')
    const document = parseDocument(match[1])
    if (timing) {
      const triggers = document.get('triggers')?.toJSON() ?? []
      const indices = triggers.flatMap((trigger, index) => trigger.provider === 'schedule' && trigger.schedule ? [index] : [])
      if (indices.length === 1) document.setIn(['triggers', indices[0], 'schedule', 'cron'], cron.trim())
      else if (!indices.length && document.hasIn(['x-blackarc', 'everyMinutes'])) {
        document.set('triggers', [...triggers, { provider: 'schedule', event: 'cron_fired', schedule: { cron: cron.trim() } }])
      } else throw new HttpError(422, 'Edit this automation in Blueprint & files to preserve its triggers')
      document.setIn(['x-blackarc', 'timezone'], timezone)
      document.deleteIn(['x-blackarc', 'everyMinutes'])
    } else {
      document.set('enabled', enabled)
      document.setIn(['x-blackarc', 'enabled'], enabled)
    }
    files[path] = '---\n' + document.toString() + '---\n' + sourceText.slice(match[0].length)
    return { revision: (await update(id, { files, revision })).revision }
  }

  return { get, source, create, update, assignModel, saveAutomation, updateAutomation, saveMcp,
    list: () => [...entries].map(([id, { definition, editable }]) => ({ id, name: definition.name, editable })) }
}
