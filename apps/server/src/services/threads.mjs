import { runParallel } from './parallel.mjs'
import { pinModel, resolveModel } from '../../../../packages/model-providers/src/config.mjs'
import { networkAllows, runtimeDenial } from '../../../../packages/factory-policy/src/index.mjs'
import { repositoryPlan } from '../../../../packages/factory-policy/src/repositories.mjs'
import { loadHookPolicies } from '../../../../packages/factory-policy/src/hooks.mjs'
import { deliverPullRequest } from '../../../../packages/github-delivery/src/index.mjs'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { applyGateDecision, applyParallelResult, applyWorkerResult, initialState, settleState } from '../../../../packages/engine/src/index.mjs'
import { changeDirectory, demoSpec, readSpec } from '../../../../packages/engine/src/openspec.mjs'
import { judgeWorkflow, runWorker } from '../../../../packages/harness-api/src/index.mjs'
import { attachmentPath, exportPatch, listDeliverables, prepareAttachedWorkspace, prepareWorkspace, readTrackedFile, useWorkspaceTool, workspacePath } from '../../../../packages/sandbox/src/index.mjs'

export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function inputText(value, name, max, optional = false) {
  if (optional && (value === undefined || value === '')) return ''
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new HttpError(400, `${name} must contain 1 to ${max} characters`)
  }
  return value.trim()
}

function publicThread(thread, detail = false) {
  const { state, definition, specDocuments, modelSelection, automationKey, eventContext, attachments = [], ...result } = thread
  const blueprint = definition.blueprints.find((item) => item.id === thread.blueprintId)
  result.conversational = blueprint?.conversational ?? definition.workers.some((worker) => worker.id === thread.blueprintId)
  result.hasSpec = Boolean(specDocuments?.length)
  if (!detail) return result
  return {
    ...result,
    blueprint,
    models: Object.fromEntries(Object.entries(modelSelection ?? {}).map(([worker, { provider, model }]) => [worker, { provider, model }])),
    attachments: attachments.map(({ name, text }) => ({ name, size: Buffer.byteLength(text) })),
    outputs: state.history.map(({ stageId, worker, output, decisions }) => ({ stageId, worker, text: output, decisions })),
  }
}

export function createThreads(config, factories, store) {
  const changes = new EventEmitter()
  changes.setMaxListeners(0)
  const active = new Map()
  const tasks = new Set()
  let stopping = false
  let deliveryController

  function save(thread, type, message, data) {
    const saved = store.save(thread, type, message, data)
    changes.emit('change', { id: saved.id, status: saved.status })
    return saved
  }

  for (const thread of store.byStatus('running')) {
    save({ ...thread, status: 'failed' }, 'thread.interrupted', 'The server stopped during this stage. Start a new thread to retry.')
  }

  function fromState(thread, state) {
    return {
      ...thread, state,
      status: ['ready', 'routing', 'parallel'].includes(state.status) ? 'queued' : state.status,
      stageId: state.stageId,
      gate: state.gate && {
        ...state.gate, stageId: state.stageId,
        instance: state.history.length + '-' + (state.gateIndex ?? 0),
      },
    }
  }

  function find(id) {
    const thread = store.get(id)
    if (!thread) throw new HttpError(404, 'Thread not found')
    return thread
  }

  function get(id) {
    return { ...publicThread(find(id), true), events: store.events(id) }
  }

  function patchPath(id) {
    return join(config.dataDir, 'workspaces', id, 'changes.patch')
  }

  function admittedWorkers(definition, blueprint) {
    if (definition.governance?.requireSpecApproval && !blueprint.specDriven) {
      throw new HttpError(422, 'Factory governance requires an OpenSpec approval workflow')
    }
    const ids = new Set([blueprint.worker, ...blueprint.stages.map(({ worker }) => worker)].filter(Boolean))
    return [...ids].map((id) => {
      const worker = definition.workers.find((item) => item.id === id)
      const denial = runtimeDenial(definition, worker, config)
      if (denial) throw new HttpError(422, denial)
      return worker
    })
  }

  async function completePatch(thread, repo, signal) {
    const patch = await exportPatch(repo, signal)
    if (patch.length) await writeFile(patchPath(thread.id), patch, { mode: 0o600 })
    const destination = config.github?.destinations.get(thread.projectId)
    const blueprint = thread.definition.blueprints.find(({ id }) => id === thread.blueprintId)
    const eligible = patch.length && destination && networkAllows([thread.definition.governance?.networkPolicy], 'https://api.github.com') &&
      !thread.benchmark && !blueprint?.conversational && thread.state.history.some((item) =>
      item.decisions.some(({ approved }) => approved))
    return { changed: patch.length > 0, files: patch.length ? await listDeliverables(repo, signal) : [], delivery: eligible ? { status: thread.definition.githubDelivery === 'automatic' ? 'queued' : 'available', ...destination } : undefined }
  }

  async function execute(thread, controller) {
    const { signal } = controller
    const modelConfig = thread.mode === 'model' ? config.model : null
    const blueprint = thread.definition.blueprints.find(({ id }) => id === thread.blueprintId)
    try {
      const workers = admittedWorkers(thread.definition, blueprint)
      if (thread.finalizing) {
        const artifact = await completePatch(thread, workspacePath(config.dataDir, thread.id), signal)
        signal.throwIfAborted()
        save({ ...thread, artifact, finalizing: false, status: 'completed' }, 'thread.completed', 'Workflow completed')
        return
      }
      if (thread.mode === 'model' && !modelConfig) throw new Error('Restore the original model provider or start a new thread.')
      function trace(type, data, stageId = thread.stageId, worker = null) {
        if (signal.aborted) return
        const label = { model: 'Model request', routing: 'Routing decision' }[type] ?? data.name
        save(thread, type + '.finished', label + (data.ok ? ' completed' : ' failed'), { ...data, stageId, worker })
      }
      const settle = (state) => settleState(thread.definition, thread.blueprintId, state, (decision) => judgeWorkflow({
        config: modelConfig, worker: thread.definition.workers.find(({ id }) => id === decision.worker),
        thread, signal, decision,
        onTrace: (type, data) => trace(type, {
          ...data, condition: data.selected == null ? undefined : decision.conditions[data.selected],
        }, decision.stageId, decision.worker),
      }))
      let repo
      if (thread.mode === 'model') {
        if (!thread.state.history.length && !thread.workspaceReady) {
          const project = thread.projectId && config.projects[thread.projectId]
          if (thread.projectId && !project) throw new Error('The selected repository is no longer registered')
          try {
            repo = await prepareWorkspace(config.dataDir, thread.id, project, signal, thread.benchmark?.commit)
            for (const checkout of thread.repositoryCheckouts ?? []) {
              if (checkout.id === thread.projectId) continue
              const path = config.projects[checkout.id]
              if (!path) throw new Error('A required repository is no longer registered')
              await prepareAttachedWorkspace(config.dataDir, thread.id, checkout.id, path, signal, checkout.commit)
            }
          } catch {
            signal.throwIfAborted()
            throw new Error(thread.benchmark?.commit
              ? 'Unable to prepare the benchmark workspace at its pinned commit.'
              : 'Unable to clone or initialize the Git workspace. Verify the configured repository and Git installation.')
          }
          thread = { ...thread, workspaceReady: true }
        } else {
          repo = workspacePath(config.dataDir, thread.id)
        }
      }
      const attached = new Map((thread.repositoryCheckouts ?? []).filter(({ id }) => id !== thread.projectId)
        .map(({ id }) => [id, attachmentPath(config.dataDir, thread.id, id)]))
      const policies = new Map()
      async function hooksFor(worker, hookSignal = signal) {
        if (policies.has(worker.id)) return policies.get(worker.id)
        const loaded = await loadHookPolicies(worker.hooks,
          (key, path) => {
            const checkout = thread.repositoryCheckouts?.find((item) => item.key === key)
            const directory = checkout && (checkout.id === thread.projectId ? repo : attached.get(checkout.id))
            if (!directory || !repo) throw new Error('The hook repository is unavailable')
            return readTrackedFile(directory, path, hookSignal)
          },
          (message) => save(thread, 'hook.diagnostic', message, { worker: worker.id }))
        policies.set(worker.id, loaded)
        return loaded
      }
      for (const worker of workers) await hooksFor(worker)
      const ready = await settle(thread.state)
      signal.throwIfAborted()
      const specPath = blueprint.specDriven ? changeDirectory(thread.id) : undefined
      async function runStage(stage, repo, history, stageSignal, preparingSpec = false) {
        const worker = thread.definition.workers.find(({ id }) => id === stage.worker)
        let remaining = 6
        async function dispatch(current, request, runSignal, chain) {
          const delegates = thread.definition.dynamicWorkers && chain.length < 3
            ? thread.definition.workers.filter((candidate) => !chain.includes(candidate.id) && candidate.spawnableBy?.includes(current.id))
              .map(({ id }) => id) : []
          return runWorker({
            config: modelConfig, worker: current, stage, thread: {
              ...thread, ...(request && { prompt: request, messages: [] }), state: { ...thread.state, history },
            },
            repo, attachedRepositories: attached, hooks: await hooksFor(current, runSignal),
            signal: runSignal, preparingSpec, specPath, delegates,
            delegate: async (args, childSignal) => {
              if (!delegates.includes(args?.worker)) throw new Error('This worker cannot spawn the requested delegate')
              if (remaining <= 0) throw new Error('The task has reached its delegation limit')
              const assignment = inputText(args?.request, 'Delegated request', 4_000)
              const child = thread.definition.workers.find(({ id }) => id === args.worker)
              const denial = runtimeDenial(thread.definition, child, config)
              if (denial) throw new Error(denial)
              if (!thread.modelSelection?.[child.id]) throw new Error('The delegated worker has no pinned model')
              const childRepositories = repositoryPlan(thread.definition, [child], thread.projectId, config, thread.benchmark)
              for (const checkout of childRepositories.checkouts) {
                if (thread.repositoryCheckouts?.some(({ key }) => key === checkout.key)) continue
                const directory = await prepareAttachedWorkspace(config.dataDir, thread.id, checkout.id,
                  config.projects[checkout.id], childSignal, checkout.commit)
                thread = { ...thread, repositoryCheckouts: [...(thread.repositoryCheckouts ?? []), checkout] }
                attached.set(checkout.id, directory)
              }
              remaining -= 1
              const childId = 'child_' + randomUUID()
              save(thread, 'child.started', 'Delegated worker started', { childId, worker: child.id, parent: current.id })
              try {
                const output = await dispatch(child, assignment, childSignal, [...chain, child.id])
                save(thread, 'child.completed', 'Delegated worker finished', { childId, worker: child.id })
                return output
              } catch (error) {
                save(thread, 'child.failed', 'Delegated worker failed', { childId, worker: child.id })
                throw error
              }
            },
            runnerImage: config.runnerImage, remoteRunner: config.remoteRunner, mcpConfig: config.mcp,
            composioConfig: config.composio, httpToolConfig: config.httpTools,
            onTrace: (type, data) => trace(type, data, stage.id, current.id),
          })
        }
        return dispatch(worker, null, stageSignal, [worker.id])
      }
      if (ready.status === 'parallel') {
        const stage = blueprint.stages.find(({ id }) => id === ready.stageId)
        thread = save({ ...fromState(thread, ready), status: 'running' }, 'parallel.started', 'Parallel scope started')
        const children = blueprint.stages.filter(({ parentId }) => parentId === stage.id)
        const outputs = await runParallel({
          branches: children, repo, signal, directory: join(config.dataDir, 'workspaces', thread.id),
          limit: config.parallelism ?? 3,
          work: (child, workspace, previous, childSignal) =>
            runStage(child, workspace, [...ready.history, ...previous], childSignal),
        })
        const state = await settle(applyParallelResult(thread.definition, thread.blueprintId, ready, outputs))
        const next = fromState(thread, state)
        if (next.status === 'completed' && repo) next.artifact = await completePatch(next, repo, signal)
        signal.throwIfAborted()
        save(next, 'parallel.completed', stage.name + ' joined', { stageId: stage.id, branches: outputs.map(({ stageId }) => stageId) })
        if (next.status === 'waiting') save(next, 'gate.opened', next.gate.prompt)
        if (next.status === 'completed') save(next, 'thread.completed', 'Workflow completed')
        return
      }
      if (ready.status !== 'ready') {
        const next = fromState(thread, ready)
        if (next.status === 'completed' && repo) next.artifact = await completePatch(next, repo, signal)
        signal.throwIfAborted()
        save(next, next.status === 'waiting' ? 'gate.opened' : 'thread.completed', next.gate?.prompt ?? 'Workflow completed')
        return
      }
      const stage = blueprint.stages.find(({ id }) => id === ready.stageId)
      const worker = thread.definition.workers.find(({ id }) => id === stage.worker)
      if (thread.stageId !== stage.id || thread.state.status !== 'ready') {
        thread = save({ ...fromState(thread, ready), status: 'running' }, 'stage.started', 'Worker started', { worker: worker.id })
      } else {
        thread = { ...thread, state: ready }
      }
      const preparingSpec = blueprint.specDriven && stage.id === blueprint.start && !thread.specDocuments
      const output = await runStage(stage, repo, thread.state.history, signal, preparingSpec)
      signal.throwIfAborted()
      if (preparingSpec) thread = { ...thread, specDocuments: repo ? await readSpec(repo, thread.id) : demoSpec(thread) }
      const state = await settle(applyWorkerResult(thread.definition, thread.blueprintId, thread.state, { output }))
      const next = fromState(thread, state)
      if (next.status === 'completed' && repo) next.artifact = await completePatch(next, repo, signal)
      signal.throwIfAborted()
      save(next, 'stage.completed', `${stage.name} completed`, { stageId: stage.id, worker: worker.id })
      if (next.status === 'waiting') save(next, 'gate.opened', next.gate.prompt)
      if (next.status === 'completed') save(next, 'thread.completed', 'Workflow completed')
    } catch (error) {
      if (store.get(thread.id)?.status !== 'running') return
      const detail = signal.aborted ? 'Server stopped during this stage. Start a new thread to retry.'
        : error.name === 'TimeoutError' ? 'The worker reached its time limit.'
          : error.code ? `Stage failed (${error.code})` : error.message
      save({ ...thread, status: 'failed', gate: null }, 'stage.failed', detail)
    }
  }

  function pumpDelivery() {
    if (stopping || deliveryController) return
    const thread = store.pendingDelivery()
    if (!thread) return
    const controller = new AbortController()
    deliveryController = controller
    const delivery = thread.artifact.delivery
    function update(status, message, extra = {}) {
      save({ ...thread, artifact: { ...thread.artifact, delivery: { ...delivery, ...extra, status } } }, 'delivery.' + status, message)
    }
    const task = (async () => {
      try {
        const destination = config.github?.destinations.get(thread.projectId)
        if (!networkAllows([thread.definition.governance?.networkPolicy], 'https://api.github.com')) {
          throw new Error('Factory governance denies GitHub delivery')
        }
        if (!destination || destination.repo !== delivery.repo || destination.base !== delivery.base) {
          throw new Error('The GitHub destination has changed since the run completed')
        }
        update('running', 'Publishing draft pull request')
        const pull = await deliverPullRequest({
          config: config.github, projectId: thread.projectId, threadId: thread.id, title: thread.title,
          repo: workspacePath(config.dataDir, thread.id), patchPath: patchPath(thread.id), signal: controller.signal,
        })
        if (!controller.signal.aborted) update('completed', 'Draft pull request is ready', { pull })
      } catch (error) {
        if (!controller.signal.aborted) update('failed', 'GitHub delivery failed', { error: error.message })
      }
    })().finally(() => {
      tasks.delete(task)
      deliveryController = null
      pumpDelivery()
    })
    tasks.add(task)
    task.catch((error) => console.error('Delivery persistence failure:', error.message))
  }

  function retryDelivery(id) {
    const thread = find(id)
    const delivery = thread.artifact?.delivery
    if (!['available','failed'].includes(delivery?.status)) throw new HttpError(409, 'This thread has no draft delivery ready to queue')
    save({ ...thread, artifact: { ...thread.artifact, delivery: { ...delivery, status: 'queued', error: undefined } } },
      'delivery.queued', 'Draft pull request delivery queued')
    queueMicrotask(pumpDelivery)
    return get(id)
  }

  function pump() {
    pumpDelivery()
    if (stopping || active.size >= config.concurrency) return
    const pending = store.byStatus('queued')
    for (const thread of pending) {
      if (active.size >= config.concurrency) break
      if (active.has(thread.id)) continue
      const controller = new AbortController()
      active.set(thread.id, controller)
      const running = save({ ...thread, status: 'running' }, thread.state.status === 'routing' ? 'routing.started' : 'stage.started', thread.finalizing ? 'Exporting patch' : thread.state.status === 'routing' ? 'Resolving workflow' : 'Worker started')
      const task = execute(running, controller).finally(() => {
        active.delete(thread.id)
        tasks.delete(task)
        pump()
      })
      tasks.add(task)
      task.catch((error) => console.error('Worker persistence failure:', error.message))
    }
  }

  function create(body, factoryId = 'default', automationKey, eventContext, options) {
    let definition = options?.definition ?? factories.get(factoryId).definition
    if (automationKey) {
      const existing = store.byAutomation(automationKey)
      if (existing) return get(existing.id)
    }
    const attachments = body.attachments ?? []
    const names = new Set()
    let size = 0
    if (!Array.isArray(attachments) || attachments.length > 6) throw new HttpError(400, 'Attach up to six text data files')
    for (const file of attachments) {
      if (!file || typeof file.name !== 'string' || file.name.length > 120 ||
          !/^[^/\\\x00-\x1f]+\.(csv|tsv|txt|md|json|ya?ml)$/i.test(file.name) ||
          typeof file.text !== 'string' || names.has(file.name)) {
        throw new HttpError(400, 'Use uniquely named CSV, TSV, TXT, Markdown, JSON or YAML files')
      }
      names.add(file.name)
      size += Buffer.byteLength(file.text)
    }
    if (size > 48 * 1024) throw new HttpError(413, 'Attachments exceed the 48 KiB total limit')
    const title = inputText(body.title, 'Title', 180)
    const prompt = inputText(body.prompt, 'Request', 12_000)
    const blueprintId = inputText(body.blueprintId ?? definition.blueprints[0]?.id, 'Blueprint', 100)
    const blueprint = definition.blueprints.find(({ id }) => id === blueprintId)
    if (!blueprint || (blueprint.internal && !options?.automation)) throw new HttpError(400, 'Unknown blueprint')
    if (options?.workerOverride && blueprint.worker) {
      definition = { ...definition, workers: definition.workers.map((worker) => worker.id === blueprint.worker
        ? { ...worker, ...options.workerOverride } : worker) }
    }
    const workers = admittedWorkers(definition, blueprint)
    const requestedProject = inputText(body.projectId ?? '', 'Project', 80, true) || null
    if (requestedProject && (!Object.hasOwn(config.projects, requestedProject) ||
        (definition.projects && !definition.projects.includes(requestedProject)))) throw new HttpError(400, 'Unknown project')
    let repositories
    try { repositories = repositoryPlan(definition, workers, requestedProject, config, options?.benchmark) }
    catch (error) { throw new HttpError(422, error.message) }
    const modelSelection = {}
    if (config.model) {
      if (definition.composio?.length && !config.composio) throw new HttpError(422, 'Configure BSF_COMPOSIO_API_KEY for this factory')
      const missing = definition.customTools?.find((id) => !config.httpTools?.has(id))
      if (missing) throw new HttpError(422, 'Register the configured HTTP tool: ' + missing)
      for (const worker of workers) {
        let selected
        try { selected = resolveModel(config.model, worker) }
        catch (error) { throw new HttpError(422, error.message) }
        if (!selected) throw new HttpError(422, 'No model configured for ' + worker.name)
        if (!selected.profile.configured) throw new HttpError(422, 'Set the credentials for model provider ' + selected.profile.id)
        modelSelection[worker.id] = pinModel(selected)
      }
      if (definition.dynamicWorkers) {
        for (const worker of definition.workers) {
          if (modelSelection[worker.id]) continue
          try {
            const selected = resolveModel(config.model, worker)
            if (selected?.profile.configured) modelSelection[worker.id] = pinModel(selected)
          } catch {
            // An optional delegate without a usable profile is rejected if called.
          }
        }
      }
    }
    const id = `thr_${randomUUID()}`
    const thread = fromState({
      id, title, prompt, blueprintId, projectId: repositories.primary, repositoryCheckouts: repositories.checkouts,
      definition, factoryId, automationKey, eventContext, attachments, modelSelection,
      benchmark: options?.benchmark,
      mode: config.model ? 'model' : 'demo',
      definitionDigest: definition.digest, createdAt: new Date().toISOString(),
    }, initialState(definition, blueprintId))
    save(thread, 'thread.created', 'Thread queued')
    queueMicrotask(pump)
    return get(id)
  }

  function createBenchmark({ definition, blueprintId, title, prompt, projectId, commit, checkouts, batchId, trialId }, factoryId) {
    if (!config.model) throw new HttpError(422, 'Configure a model provider to run benchmarks')
    return create({ title, prompt, blueprintId, projectId }, factoryId, 'benchmark:' + trialId, undefined, {
      definition: { ...definition, githubDelivery: 'manual', composio: [], mcp: {}, customTools: [] },
      benchmark: { batchId, trialId, commit, checkouts },
    })
  }

  function gate(id, body) {
    const thread = find(id)
    const { gateId, decision, instance } = body
    const note = inputText(body.note, 'Note', 4_000, true)
    if (thread.status !== 'waiting' || thread.gate?.id !== gateId) throw new HttpError(409, 'This gate is no longer pending')
    if (instance !== undefined && instance !== thread.gate.instance) throw new HttpError(409, 'This approval has changed. Review the current gate.')
    if (!['approve', 'reject'].includes(decision)) throw new HttpError(400, 'Decision must be approve or reject')
    const approved = decision === 'approve'
    const nextState = applyGateDecision(thread.definition, thread.blueprintId, thread.state, { approved, response: note })
    const next = fromState(thread, nextState)
    // A final-stage gate can complete without another worker. Export its patch in the queue.
    if (next.status === 'completed' && thread.mode === 'model') {
      next.status = 'queued'
      next.finalizing = true
    }
    save(next, approved ? 'gate.approved' : 'gate.rejected', approved ? 'Gate approved' : 'Gate rejected', { gateId, note, stageId: thread.stageId })
    if (next.status === 'waiting') save(next, 'gate.opened', next.gate.prompt)
    if (next.status === 'completed') save(next, 'thread.completed', 'Workflow completed')
    queueMicrotask(pump)
    return get(id)
  }

  function cancel(id) {
    const thread = find(id)
    if (!['queued', 'running', 'waiting'].includes(thread.status)) throw new HttpError(409, 'This thread has already ended')
    save({ ...thread, status: 'canceled', gate: null }, 'thread.canceled', 'Thread canceled')
    active.get(id)?.abort()
    return get(id)
  }

  function message(id, body) {
    const thread = find(id)
    if (!publicThread(thread).conversational) throw new HttpError(409, 'Workflow threads accept input at approval gates')
    if (thread.status !== 'completed') throw new HttpError(409, 'Wait for the current turn to finish')
    if (thread.mode === 'model' && !config.model) throw new HttpError(409, 'Restore the original model provider to continue this conversation')
    const previous = thread.messages ?? []
    if (previous.length >= 24) throw new HttpError(409, 'This conversation reached its turn limit')
    const text = inputText(body.message, 'Message', 12_000)
    const state = { ...initialState(thread.definition, thread.blueprintId), history: thread.state.history }
    const messages = [...previous, { text, time: new Date().toISOString() }]
    save(fromState({ ...thread, messages, artifact: null }, state), 'thread.message', 'Follow-up queued')
    queueMicrotask(pump)
    return get(id)
  }

  function spec(id) {
    const thread = find(id)
    if (!thread.specDocuments) throw new HttpError(404, 'This thread has no OpenSpec package')
    return { changeId: changeDirectory(id).split('/').at(-1), documents: thread.specDocuments }
  }

  async function patch(id) {
    const thread = find(id)
    if (thread.status !== 'completed' || !thread.artifact?.changed) throw new HttpError(404, 'This thread has no patch')
    return readFile(patchPath(id))
  }

  async function deliverable(id, path) {
    const thread = find(id)
    if (thread.status !== 'completed' || !thread.artifact?.files?.some((file) => file.path === path)) {
      throw new HttpError(404, 'Deliverable not found')
    }
    try { return await useWorkspaceTool(workspacePath(config.dataDir, id), 'read_file', { path }, false) }
    catch { throw new HttpError(404, 'Deliverable is unavailable') }
  }

  queueMicrotask(pump)
  return {
    changes, create, createBenchmark, gate, cancel, get, message, patch, spec, retryDelivery, deliverable,
    evaluationDefinition: (id) => find(id).definition,
    list: (factoryId) => store.list(factoryId).map((thread) => publicThread(thread)),
    async close() {
      stopping = true
      deliveryController?.abort()
      for (const controller of active.values()) controller.abort()
      await Promise.allSettled(tasks)
    },
  }
}
