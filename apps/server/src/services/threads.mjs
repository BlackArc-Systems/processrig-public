import { joinEvents, lifecycleEvents } from '../../../../packages/automation/src/lifecycle.mjs'
import { matchLifecycleJobs } from './lifecycle-hooks.mjs'
import { runParallel } from './parallel.mjs'
import { pinModel, resolveModel } from '../../../../packages/model-providers/src/config.mjs'
import { networkAllows, runtimeDenial } from '../../../../packages/factory-policy/src/index.mjs'
import { repositoryPlan } from '../../../../packages/factory-policy/src/repositories.mjs'
import { loadHookPolicies } from '../../../../packages/factory-policy/src/hooks.mjs'
import { deliverPullRequest } from '../../../../packages/github-delivery/src/index.mjs'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { applyGateDecision, applyParallelResult, applyWorkerResult, initialState, settleState } from '../../../../packages/engine/src/index.mjs'
import { changeDirectory, demoSpec, readSpec } from '../../../../packages/engine/src/openspec.mjs'
import { judgeWorkflow, runWorker, WorkerInputRequired } from '../../../../packages/harness-api/src/index.mjs'
import { attachmentPath, exportPatch, inspectWorkspacePatch, listDeliverables, prepareAttachedWorkspace, prepareWorkspace, readTrackedFile, useWorkspaceTool, workspacePath } from '../../../../packages/sandbox/src/index.mjs'
import { appendArtifactRevision, collectReviewFiles, createArtifactReview, readArtifactReview, summarizeArtifactReview } from './artifact-review.mjs'
import { checkpointWorkspace, exists, restoreWorkspace } from './stage-workspace.mjs'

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

const stageInputLimit = 6

function inputAttachments(attachments = []) {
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
  return attachments.map(({ name, text }) => ({ name, text }))
}

function gateKey(state) {
  return state.gate && [state.stageId, state.history.length, state.gateIndex ?? 0].join(':')
}

function activeReview(thread) {
  return thread.artifactReviews?.findLast((review) => review.gateKey === gateKey(thread.state))
}

function specApproved(thread, blueprint) {
  const stageId = blueprint.specStage ?? blueprint.start
  const gate = blueprint.stages.find(({ id }) => id === stageId)?.gates.find(({ when }) => !when)
  return thread.state.history.some((entry) => entry.stageId === stageId &&
    entry.decisions.some(({ approved, gateId }) => approved && gateId === gate?.id))
}

function reviewAccess(thread, review) {
  const current = thread.status === 'waiting' && activeReview(thread)?.id === review.id
  return { canEdit: current && Boolean(review.versions.at(-1).files.length), canRequestChanges: current }
}

function publicThread(thread, detail = false) {
  const { state, definition, specDocuments, modelSelection, automationKey, eventContext,
    artifactReviews, reviewRequest, reviewToApply, hookHold, hookLineage, hookRootId, hookResults,
    stageAttempt, stageInputs, restoreAttempt, failedAttempts, attachments = [], ...result } = thread
  const blueprint = definition.blueprints.find((item) => item.id === thread.blueprintId)
  result.conversational = blueprint?.conversational ?? definition.workers.some((worker) => worker.id === thread.blueprintId)
  if (hookHold) {
    result.gate = null
    result.artifact = null
    result.hookWait = { pending: hookHold.pending.length, children: hookHold.children }
  }
  result.hasSpec = Boolean(specDocuments?.length)
  result.retryStageId = thread.status === 'failed' && !thread.benchmark ? stageAttempt?.id : undefined
  if (!detail) return result
  const review = activeReview(thread) ?? artifactReviews?.at(-1)
  return {
    ...result,
    review: review && { ...summarizeArtifactReview(review, reviewAccess(thread, review)), pending: Boolean(reviewRequest) },
    reviewHistory: artifactReviews?.map(({ id, stageId, gateId, versions }) => ({
      id, stageId, gateId, revision: versions.at(-1).revision,
    })),
    blueprint,
    models: Object.fromEntries(Object.entries(modelSelection ?? {}).map(([worker, { provider, model }]) => [worker, { provider, model }])),
    attachments: attachments.map(({ name, text }) => ({ name, size: Buffer.byteLength(text) })),
    intake: eventContext?.reference,
    failedAttempts: failedAttempts ?? [],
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
  let pumpScheduled = false

  function requestPump() {
    if (stopping || pumpScheduled) return
    pumpScheduled = true
    setImmediate(() => {
      pumpScheduled = false
      pump()
    })
  }

  function save(thread, type, message, data, finishedJob) {
    const jobs = Object.hasOwn(lifecycleEvents, type) && thread.definition.automations?.some(({ enabled, hooks }) => enabled && hooks?.length)
      ? matchLifecycleJobs(thread, type, data, store.jobCount(thread.id)) : []
    const blocking = jobs.filter(({ rule }) => rule.waitForCompletion)
    const next = blocking.length && joinEvents.includes(type) ? {
      ...thread, status: 'hook-wait', hookHold: { status: thread.status, pending: blocking.map(({ rule }) => rule.id), children: [] },
    } : thread
    const saved = store.save(next, type, message, data, jobs, finishedJob)
    changes.emit('change', { id: saved.id, status: saved.status })
    if (jobs.length || saved.hookParent && ['completed', 'failed', 'canceled', 'rejected'].includes(saved.status)) requestPump()
    return saved
  }

  function announceState(thread) {
    if (thread.status === 'waiting') {
      const worker = thread.state.history.at(-1)?.worker
      save(thread, 'gate.opened', thread.gate.prompt, { gateId: thread.gate.id, worker })
    }
    if (thread.status === 'completed') save(thread, 'thread.completed', 'Workflow completed')
  }

  function failStage(thread, event, detail) {
    const attempt = thread.stageAttempt
    const failedAttempts = (thread.failedAttempts ?? []).filter(({ id }) => id !== attempt?.id)
    if (attempt) failedAttempts.push(attempt)
    const blueprint = thread.definition.blueprints.find(({ id }) => id === thread.blueprintId)
    const worker = blueprint.stages.find(({ id }) => id === thread.stageId)?.worker
    save({ ...thread, status: 'failed', gate: null, failedAttempts }, event, detail, { stageId: thread.stageId, worker })
  }

  function processHooks() {
    const jobs = store.pendingJobs()
    for (const job of jobs) {
      const { id, parentId, rule, event, output, lineage, fence } = job
      const parent = store.get(parentId)
      const rootId = parent.hookRootId ?? parent.id
      const factoryId = rule.targetFactory ?? parent.factoryId
      const data = { automationId: rule.id, context: event, factoryId }
      let child
      let reason
      const canceled = rule.waitForCompletion && parent.status !== 'hook-wait'
      try {
        if (canceled) throw new HttpError(409, 'The parent is no longer waiting for this hook.')
        child = store.byAutomation(id)
        if (!child) {
          if (fence || store.hookTreeSize(rootId) >= 64) throw new HttpError(429, 'The run reached its hook dispatch limit.')
          const definition = factoryId === parent.factoryId ? parent.definition : factories.get(factoryId).definition
          child = create({ title: rule.name.slice(0, 180), prompt: rule.prompt, projectId: rule.projectId, blueprintId: rule.blueprintId },
            factoryId, id, { context: { ...event, runId: parentId, factoryId: parent.factoryId, output } },
            { definition, automation: true, workerOverride: rule.workerOverride, hookLineage: lineage,
              hookRootId: rootId, hookParent: { id: parentId, factoryId: parent.factoryId } })
        }
      } catch (error) {
        if (error.code?.startsWith?.('ERR_SQLITE')) throw error
        if (!(error instanceof HttpError)) console.error('Could not start lifecycle hook:', error.message)
        reason = error instanceof HttpError ? error.message : 'Child dispatch failed.'
      }
      const hold = parent.hookHold
      const updated = !canceled && rule.waitForCompletion ? { ...parent, hookHold: {
        ...hold, pending: hold.pending.filter((ruleId) => ruleId !== rule.id),
        children: child ? [...hold.children, { id: child.id, name: rule.name }] : hold.children,
        failure: hold.failure ?? reason,
      } } : parent
      save(updated, child ? 'hook.dispatched' : 'hook.dispatch_failed', child ? `${rule.name} started` : `${rule.name} could not start`,
        { ...data, childId: child?.id, reason }, id)
    }
    if (jobs.length === 100) requestPump()

    for (const parent of store.byStatus('hook-wait')) {
      const hold = parent.hookHold
      if (hold.pending.length) continue
      const children = hold.children.map(({ id }) => store.get(id))
      const failure = hold.failure ?? children.find(({ status }) => ['failed', 'canceled', 'rejected'].includes(status))?.title
      if (failure) {
        save({ ...parent, hookHold: null, gate: null, artifact: null, status: 'failed' }, 'hook.failed',
          'Required hook did not complete. ' + failure)
        cancelRequiredChildren(hold)
      } else if (children.every(({ status }) => status === 'completed')) {
        const results = children.map((child) => ({ id: child.id, title: child.title, output: child.state.history.at(-1)?.output?.slice(0, 2_000) }))
        const resumed = save({ ...parent, hookHold: null, status: hold.status,
          hookResults: [...(parent.hookResults ?? []), ...results].slice(-6),
        }, 'hook.resumed', 'Required hooks completed')
        announceState(resumed)
      }
    }
  }

  for (const thread of store.byStatus('running')) {
    if (thread.reviewRequest) {
      save(fromState({ ...thread, reviewRequest: null }, thread.state), 'review.failed', 'Revision interrupted. The previous draft is still awaiting approval.')
      continue
    }
    failStage(thread, 'thread.interrupted', 'The server stopped during this stage.')
  }

  function fromState(thread, state) {
    const active = activeReview({ ...thread, state })
    return {
      ...thread, state,
      status: ['ready', 'routing', 'parallel'].includes(state.status) ? 'queued' : state.status,
      stageId: state.stageId,
      gate: state.gate && {
        ...state.gate, stageId: state.stageId,
        instance: state.history.length + '-' + (state.gateIndex ?? 0) + (active && active.versions.length > 1 ? '-r' + active.versions.at(-1).revision : ''),
      },
    }
  }

  async function withArtifactReview(thread, repo, signal) {
    if (thread.status !== 'waiting' || activeReview(thread)) return thread
    const blueprint = thread.definition.blueprints.find(({ id }) => id === thread.blueprintId)
    const spec = blueprint.specDriven && thread.stageId === (blueprint.specStage ?? blueprint.start) &&
      !(thread.artifactReviews ?? []).some((item) => item.spec) &&
      !specApproved(thread, blueprint)
    const files = await collectReviewFiles({ repo, specDocuments: spec ? thread.specDocuments : undefined, signal })
    const review = createArtifactReview({ id: 'rev_' + randomUUID(), gateId: thread.gate.id, stageId: thread.stageId,
      gateIndex: thread.state.gateIndex, files, output: thread.state.history.at(-1)?.output })
    return fromState({ ...thread,
      artifactReviews: [...(thread.artifactReviews ?? []), { ...review, spec, gateKey: gateKey(thread.state) }],
    }, thread.state)
  }

  function changedReview(thread, old, updated) {
    return fromState({ ...thread, reviewRequest: null,
      ...(updated.spec && { specDocuments: updated.versions.at(-1).files.filter(({ path }) => path.startsWith(changeDirectory(thread.id) + '/')) }),
      artifactReviews: thread.artifactReviews.map((item) => item.id === old.id ? updated : item),
    }, thread.state)
  }

  async function applyReviewFiles(repo, files) {
    for (const { path, text } of files) await useWorkspaceTool(repo, 'write_file', { path, content: text }, true)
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

  function attemptPath(id, attemptId) {
    return join(config.dataDir, 'workspaces', id, 'attempt-' + attemptId)
  }

  async function beginAttempt(thread, state, repo, signal) {
    if (thread.stageAttempt) return thread
    const running = { ...fromState(thread, state), status: 'running' }
    if (thread.benchmark) return save(running, 'stage.started', 'Worker started')
    const attempt = { id: randomUUID(), stageId: state.stageId, hasWorkspace: Boolean(repo) }
    if (repo) {
      await checkpointWorkspace(repo, attemptPath(thread.id, attempt.id))
      if (signal.aborted) await discardCheckpoint(thread, attempt)
    }
    signal.throwIfAborted()
    return save({ ...running, stageAttempt: attempt }, 'stage.checkpointed', 'Stage checkpoint ready')
  }

  async function discardCheckpoint(thread, attempt, keepEvidence = false) {
    if (attempt?.hasWorkspace) {
      const directory = attemptPath(thread.id, attempt.id)
      await rm(keepEvidence ? join(directory, 'checkpoint') : directory, { recursive: true, force: true }).catch(() => {})
    }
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
      if (thread.restoreAttempt) {
        const attempt = thread.stageAttempt
        if (attempt.hasWorkspace) {
          await restoreWorkspace(workspacePath(config.dataDir, thread.id), attemptPath(thread.id, attempt.id))
        }
        signal.throwIfAborted()
        thread = save({ ...thread, stageAttempt: null, restoreAttempt: false }, 'stage.restored', 'Stage checkpoint restored')
        await discardCheckpoint(thread, attempt, true)
      }
      if (thread.reviewToApply && thread.mode === 'model') {
        const review = thread.artifactReviews.find(({ id }) => id === thread.reviewToApply)
        await applyReviewFiles(workspacePath(config.dataDir, thread.id), review.versions.at(-1).files)
        signal.throwIfAborted()
        thread = save({ ...thread, reviewToApply: null }, 'review.applied', 'Approved artifact revision applied')
      }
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
      }), (event, scope) => {
        if (!signal.aborted) save(thread, event, scope.name + (event === 'scope.started' ? ' starting' : ' completed'),
          { stageId: scope.id, worker: scope.worker })
      })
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
      const startEvents = new Set(thread.benchmark ? [] : (thread.definition.automations ?? []).filter(({ enabled }) => enabled)
        .flatMap(({ hooks }) => (hooks ?? []).map(({ event }) => event)))
      function lifecycleTrace(stage, worker, runSignal) {
        return (event, data) => {
          if (startEvents.has(event) && !runSignal.aborted) {
            save(thread, event, event === 'tool.started' ? 'Tool starting' : 'Model request starting',
              { ...data, stageId: stage.id, worker: worker.id })
          }
        }
      }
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
      if (thread.reviewRequest) {
        const review = activeReview(thread)
        const stage = blueprint.stages.find(({ id }) => id === thread.stageId)
        const worker = thread.definition.workers.find(({ id }) => id === stage.worker)
        const current = review.versions.at(-1)
        const note = thread.reviewRequest.note
        let files = current.files
        let output
        if (repo) {
          const scratch = await mkdtemp(join(config.dataDir, 'workspaces', thread.id, 'review-'))
          try {
            await applyReviewFiles(scratch, files)
            const context = new Map([...attached, ['review-source', repo]])
            output = await runWorker({
              config: modelConfig, worker, stage, thread, repo: scratch, attachedRepositories: context,
              hooks: await hooksFor(worker), signal, artifactRevision: { note, paths: new Set(files.map(({ path }) => path)) },
              onTrace: (type, data) => trace(type, data, stage.id, worker.id),
              onLifecycle: lifecycleTrace(stage, worker, signal),
            })
            if (review.spec) await readSpec(scratch, thread.id)
            files = await Promise.all(files.map(async ({ path }) => ({
              path, text: await useWorkspaceTool(scratch, 'read_file', { path }, false),
            })))
          } finally { await rm(scratch, { recursive: true, force: true }) }
        } else {
          output = 'Demo revision recorded the requested changes:\n\n' + note
          if (review.spec) files = files.map((file) => file.path.endsWith('/design.md') ? {
            ...file, text: file.text + '\n\n## Review feedback (demo)\n\n' + note,
          } : file)
        }
        signal.throwIfAborted()
        const updated = appendArtifactRevision(review, { source: 'worker', note, files, output })
        const history = [...thread.state.history.slice(0, -1), { ...thread.state.history.at(-1), output }]
        const next = changedReview({ ...thread, state: { ...thread.state, history } }, review, updated)
        save(next, 'review.revised', 'Worker submitted a new artifact revision', { reviewId: review.id, revision: updated.versions.at(-1).revision })
        return
      }
      const ready = await settle(thread.state)
      signal.throwIfAborted()
      const specPath = blueprint.specDriven ? changeDirectory(thread.id) : undefined
      async function runStage(stage, repo, history, stageSignal, preparingSpec = false) {
        const worker = thread.definition.workers.find(({ id }) => id === stage.worker)
        save(thread, 'stage.entered', stage.name + ' starting', { stageId: stage.id, worker: worker.id })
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
            requiresSpecApproval: blueprint.specDriven && !specApproved(thread, blueprint),
            canRequestInput: chain.length === 1 && !thread.benchmark && (thread.stageInputs?.length ?? 0) < stageInputLimit,
            operatorInputs: thread.stageInputs?.filter(({ stageId }) => stageId === stage.id)
              .map(({ question, reason, response, attachments }) => ({ question, reason, response, attachments })),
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
              save(thread, 'child.started', 'Delegated worker started', { childId, stageId: stage.id, worker: child.id, parent: current.id })
              try {
                const output = await dispatch(child, assignment, childSignal, [...chain, child.id])
                save(thread, 'child.completed', 'Delegated worker finished', { childId, stageId: stage.id, worker: child.id })
                return output
              } catch (error) {
                save(thread, 'child.failed', 'Delegated worker failed', { childId, stageId: stage.id, worker: child.id })
                throw error
              }
            },
            runnerImage: config.runnerImage, remoteRunner: config.remoteRunner, mcpConfig: config.mcp,
            composioConfig: config.composio, httpToolConfig: config.httpTools,
            onTrace: (type, data) => trace(type, data, stage.id, current.id),
            onLifecycle: lifecycleTrace(stage, current, runSignal),
          })
        }
        return dispatch(worker, null, stageSignal, [worker.id])
      }
      if (ready.status === 'parallel') {
        const stage = blueprint.stages.find(({ id }) => id === ready.stageId)
        thread = await beginAttempt(thread, ready, repo, signal)
        thread = save({ ...fromState(thread, ready), status: 'running' }, 'parallel.started', 'Parallel scope started')
        const children = blueprint.stages.filter(({ parentId }) => parentId === stage.id)
        const outputs = await runParallel({
          branches: children, repo, signal, directory: join(config.dataDir, 'workspaces', thread.id),
          limit: config.parallelism ?? 3,
          retainFailedLayer: async (root, layer) => {
            if (!thread.stageAttempt) return
            const branches = []
            for (const [index, child] of layer.entries()) {
              if (await exists(join(root, String(index), '.git'))) branches.push({ stageId: child.id, index })
            }
            if (!branches.length) return
            await rename(root, join(attemptPath(thread.id, thread.stageAttempt.id), 'branches'))
            thread = { ...thread, stageAttempt: { ...thread.stageAttempt, branches } }
          },
          work: async (child, workspace, previous, childSignal) => {
            const output = await runStage(child, workspace, [...ready.history, ...previous], childSignal)
            childSignal.throwIfAborted()
            save(thread, 'branch.completed', child.name + ' completed', { stageId: child.id, worker: child.worker })
            return output
          },
        })
        signal.throwIfAborted()
        const state = applyParallelResult(thread.definition, thread.blueprintId, ready, outputs)
        save(fromState({ ...thread, stageAttempt: null, stageInputs: [] }, state), 'parallel.completed', stage.name + ' joined',
          { stageId: stage.id, worker: stage.worker, branches: outputs.map(({ stageId }) => stageId) })
        await discardCheckpoint(thread, thread.stageAttempt)
        return
      }
      if (ready.status !== 'ready') {
        if (ready.status === 'completed' && blueprint.specDriven && !specApproved(thread, blueprint)) {
          throw new Error('The workflow reached the end before its specification was approved')
        }
        const next = await withArtifactReview(fromState(thread, ready), repo, signal)
        if (next.status === 'completed' && repo) next.artifact = await completePatch(next, repo, signal)
        signal.throwIfAborted()
        announceState(next)
        return
      }
      const stage = blueprint.stages.find(({ id }) => id === ready.stageId)
      const worker = thread.definition.workers.find(({ id }) => id === stage.worker)
      thread = await beginAttempt(thread, ready, repo, signal)
      const preparingSpec = blueprint.specDriven && stage.id === (blueprint.specStage ?? blueprint.start) && !thread.specDocuments
      const output = await runStage(stage, repo, thread.state.history, signal, preparingSpec)
      signal.throwIfAborted()
      if (preparingSpec) thread = { ...thread, specDocuments: repo ? await readSpec(repo, thread.id) : demoSpec(thread) }
      const state = applyWorkerResult(thread.definition, thread.blueprintId, thread.state, { output })
      save(fromState({ ...thread, stageAttempt: null, stageInputs: [] }, state), 'stage.completed', `${stage.name} completed`,
        { stageId: stage.id, worker: worker.id })
      await discardCheckpoint(thread, thread.stageAttempt)
    } catch (error) {
      if (store.get(thread.id)?.status !== 'running') return
      if (thread.reviewRequest) {
        save(fromState({ ...thread, reviewRequest: null }, thread.state), 'review.failed',
          'The revision could not be completed. The previous draft is still awaiting approval.',
          { reviewId: thread.reviewRequest.id, reason: signal.aborted ? 'The service stopped.' : error.message.slice(0, 400) })
        return
      }
      if (error instanceof WorkerInputRequired && !signal.aborted) {
        const inputRequest = { id: randomUUID(), stageId: error.stageId, worker: error.worker,
          question: error.question, reason: error.reason }
        save({ ...thread, status: 'needs-input', inputRequest }, 'input.requested', 'Worker requested operator input', inputRequest)
        return
      }
      const detail = signal.aborted ? 'The server stopped during this stage.'
        : error.name === 'TimeoutError' ? 'The worker reached its time limit.'
          : error.code ? `Stage failed (${error.code})` : error.message
      failStage(thread, 'stage.failed', detail)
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
    if (thread.status !== 'completed' || !['available','failed'].includes(delivery?.status)) throw new HttpError(409, 'This thread has no draft delivery ready to queue')
    save({ ...thread, artifact: { ...thread.artifact, delivery: { ...delivery, status: 'queued', error: undefined } } },
      'delivery.queued', 'Draft pull request delivery queued')
    queueMicrotask(pumpDelivery)
    return get(id)
  }

  function pump() {
    if (stopping) return
    processHooks()
    pumpDelivery()
    if (active.size >= config.concurrency) return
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
    const attachments = inputAttachments(body.attachments ?? [])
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
      benchmark: options?.benchmark, hookParent: options?.hookParent, hookLineage: options?.hookLineage, hookRootId: options?.hookRootId,
      mode: config.model ? 'model' : 'demo',
      definitionDigest: definition.digest, createdAt: new Date().toISOString(),
    }, initialState(definition, blueprintId))
    save(thread, 'thread.created', 'Thread queued')
    requestPump()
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
    const review = activeReview(thread)
    const revision = review?.versions.at(-1).revision
    const note = inputText(body.note, 'Note', 4_000, true)
    if (thread.status !== 'waiting' || thread.gate?.id !== gateId) throw new HttpError(409, 'This gate is no longer pending')
    if (instance !== undefined && instance !== thread.gate.instance) throw new HttpError(409, 'This approval has changed. Review the current gate.')
    if (revision > 1 && instance === undefined) throw new HttpError(409, 'Review the latest artifact revision before making a decision.')
    if (!['approve', 'reject'].includes(decision)) throw new HttpError(400, 'Decision must be approve or reject')
    const approved = decision === 'approve'
    const stage = thread.definition.blueprints.find(({ id }) => id === thread.blueprintId)?.stages.find(({ id }) => id === thread.stageId)
    if (!approved && stage?.rejectTo && !note) throw new HttpError(400, 'Describe the changes needed before returning this work')
    const nextState = applyGateDecision(thread.definition, thread.blueprintId, thread.state, {
      approved, response: note, ...(review && { reviewId: review.id, revision }),
    })
    const next = fromState({ ...thread,
      ...(approved && thread.mode === 'model' && revision > 1 && { reviewToApply: review.id }),
    }, nextState)
    // A final-stage gate can complete without another worker. Export its patch in the queue.
    if (next.status === 'completed' && thread.mode === 'model') {
      next.status = 'queued'
      next.finalizing = true
    }
    announceState(save(next, approved ? 'gate.approved' : 'gate.rejected', approved ? 'Gate approved' : 'Gate rejected',
      { gateId, note, stageId: thread.stageId, worker: stage?.worker, reviewId: review?.id, revision }))
    requestPump()
    return get(id)
  }

  async function getReview(id, { reviewId, revision }) {
    let thread = find(id)
    if (!reviewId && thread.status === 'waiting' && !activeReview(thread)) {
      const instance = thread.gate.instance
      const repo = thread.mode === 'model' ? workspacePath(config.dataDir, id) : null
      const prepared = await withArtifactReview(thread, repo, AbortSignal.timeout(15_000))
      thread = find(id)
      if (!activeReview(thread) && thread.status === 'waiting' && thread.gate.instance === instance) {
        thread = save(prepared, 'review.opened', 'Artifact review opened')
      }
    }
    const review = reviewId ? thread.artifactReviews?.find((item) => item.id === reviewId)
      : activeReview(thread) ?? thread.artifactReviews?.at(-1)
    if (!review) throw new HttpError(404, 'This run has no artifact review')
    return readArtifactReview(review, { revision, ...reviewAccess(thread, review) })
  }

  function checkReview(id, body) {
    const thread = find(id)
    const review = activeReview(thread)
    if (thread.status !== 'waiting' || !review || review.id !== body.id || review.versions.at(-1).revision !== body.revision) {
      throw new HttpError(409, 'The review has changed. Reload the current draft before continuing.')
    }
    return { thread, review }
  }

  function editReview(id, body) {
    const { thread, review } = checkReview(id, body)
    const protectedPaths = thread.definition.governance?.protectedPaths ?? []
    if (typeof body.path === 'string' && protectedPaths.some((path) => body.path === path || body.path.startsWith(path + '/'))) {
      throw new HttpError(403, 'Factory governance protects this path from changes')
    }
    const updated = appendArtifactRevision(review, { source: 'operator', revision: body.revision, files: [{ path: body.path, text: body.text }] })
    const next = save(changedReview(thread, review, updated), 'review.edited', 'Operator saved a new artifact revision',
      { reviewId: review.id, revision: updated.versions.at(-1).revision, path: body.path })
    return readArtifactReview(updated, reviewAccess(next, updated))
  }

  function requestReviewChanges(id, body) {
    const { thread, review } = checkReview(id, body)
    const note = inputText(body.note, 'Feedback', 4_000)
    if (!summarizeArtifactReview(review, reviewAccess(thread, review)).canRequestChanges) {
      throw new HttpError(409, 'This gate has reached its revision limit')
    }
    save({ ...thread, status: 'queued', gate: null, reviewRequest: { id: review.id, note } },
      'review.changes_requested', 'Operator requested changes before approval', { reviewId: review.id, revision: body.revision, note })
    requestPump()
    return get(id)
  }

  function canCancel(thread) {
    return ['queued', 'running', 'waiting', 'hook-wait', 'needs-input'].includes(thread.status)
  }

  function cancelRequiredChildren(hold) {
    for (const { id } of hold?.children ?? []) {
      const child = store.get(id)
      if (canCancel(child)) cancelRun(child)
    }
  }

  function cancelRun(thread) {
    save({ ...thread, status: 'canceled', gate: null, hookHold: null, inputRequest: null }, 'thread.canceled', 'Thread canceled')
    active.get(thread.id)?.abort()
    cancelRequiredChildren(thread.hookHold)
  }

  function cancel(id) {
    const thread = find(id)
    if (!canCancel(thread)) throw new HttpError(409, 'This thread has already ended')
    cancelRun(thread)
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
    requestPump()
    return get(id)
  }

  function respondToInput(id, body) {
    const thread = find(id)
    const input = thread.inputRequest
    if (thread.status !== 'needs-input' || !input || input.id !== body.id) {
      throw new HttpError(409, 'This input request is no longer pending')
    }
    const response = inputText(body.response ?? '', 'Response', 4_000, true)
    const attachments = inputAttachments(body.attachments ?? [])
    if (!response && !attachments.length) throw new HttpError(400, 'Provide a response or attach a file')
    const next = { ...thread, status: 'queued', inputRequest: null, restoreAttempt: thread.state.status === 'parallel',
      stageInputs: [...(thread.stageInputs ?? []), { ...input, response, attachments }] }
    save(next, 'input.received', 'Operator input received', {
      inputId: input.id, stageId: input.stageId, response, files: attachments.map(({ name }) => name),
    })
    requestPump()
    return get(id)
  }

  function retryStage(id, body) {
    const thread = find(id)
    if (thread.status !== 'failed' || !thread.stageAttempt || thread.stageAttempt.id !== body.attemptId || thread.benchmark) {
      throw new HttpError(409, 'This stage attempt is no longer eligible for retry')
    }
    save({ ...thread, status: 'queued', restoreAttempt: true }, 'stage.retry_queued', 'Operator queued a stage retry',
      { attemptId: thread.stageAttempt.id })
    requestPump()
    return get(id)
  }

  async function failedPatch(id, attemptId, branch) {
    const thread = find(id)
    const attempt = thread.failedAttempts?.find((candidate) => candidate.id === attemptId)
    if (!attempt?.hasWorkspace) throw new HttpError(404, 'This attempt has no workspace patch')
    const directory = attemptPath(id, attempt.id)
    let repo = join(directory, 'partial')
    if (branch) {
      const selected = attempt.branches?.find(({ stageId }) => stageId === branch)
      if (!selected) throw new HttpError(404, 'This branch has no workspace patch')
      repo = join(directory, 'branches', String(selected.index))
    } else if (!await exists(repo)) {
      if (thread.status !== 'failed' || thread.stageAttempt?.id !== attempt.id) {
        throw new HttpError(409, 'The workspace is being restored. Try the download again shortly.')
      }
      repo = workspacePath(config.dataDir, id)
    }
    return inspectWorkspacePatch(repo, AbortSignal.timeout(45_000)).catch(() => {
      throw new HttpError(422, 'The attempt patch is unavailable or exceeds the patch size limit')
    })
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

  requestPump()
  return {
    changes, create, createBenchmark, gate, cancel, get, message, patch, spec, retryDelivery, deliverable,
    respondToInput, retryStage, failedPatch,
    getReview, editReview, requestReviewChanges,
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
