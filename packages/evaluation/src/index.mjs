import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { evaluate, publicMetrics } from './judge.mjs'
import { evaluationStore } from './store.mjs'
import { canonicalForge } from '../../ofs-loader/src/semantics.mjs'
export { loadEvaluation } from './load.mjs'

const active = new Set(['queued', 'running', 'waiting', 'judging'])
const terminal = new Set(['completed', 'failed', 'rejected', 'canceled'])

export class EvaluationError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function publicScore({ key, kind, scorer, unit, evidenceVersion, ...result }) { return result }
function publicRun({ kind, definition, suite, ...run }) { return run }

function unitsFor(scorer, thread) {
  if (scorer.scopeMode === 'task') return thread.outputs.length ? [{}] : []
  const stages = new Map(thread.blueprint?.stages.map((stage) => [stage.id, stage]))
  const leafUnits = thread.outputs.flatMap(({ stageId, worker }, outputIndex) =>
    scorer.workers?.includes(worker) || scorer.stages?.includes(stageId) ? [{ stageId, worker, outputIndex }] : [])
  const scopeUnits = []
  for (const stageId of scorer.stages ?? []) {
    if (stages.get(stageId)?.kind !== 'scope') continue
    const children = descendants(stages.values(), stageId)
    const outputIndexes = thread.outputs.flatMap((output, index) => children.has(output.stageId) ? [index] : [])
    if (outputIndexes.length) scopeUnits.push({ stageId, stageIds: [...children], outputIndexes })
  }
  return [...leafUnits, ...scopeUnits]
}

function descendants(stages, root) {
  const graph = [...stages]
  const selected = new Set([root])
  let oldSize
  do {
    oldSize = selected.size
    for (const stage of graph) if (selected.has(stage.parentId)) selected.add(stage.id)
  } while (oldSize !== selected.size)
  return selected
}

function benchmarkProjects(config, definition, task) {
  const refs = task.refs ?? (task.ref ? [task.ref] : [])
  const checkouts = refs.map((reference, index) => {
    const forge = canonicalForge(reference.codeForge)
    const repo = reference.owner + '/' + reference.repo
    const key = forge + ':' + repo
    let id = (!index && task.projectId) || config.repositoryBindings?.get(key)
    if (!id && forge === 'github.com') {
      const matches = [...(config.github?.destinations ?? [])].filter(([, item]) => item.repo.toLowerCase() === repo.toLowerCase())
      if (matches.length === 1) id = matches[0][0]
    }
    if (!id || !Object.hasOwn(config.projects, id) || (definition.projects && !definition.projects.includes(id)) ||
        (definition.repositories?.length && (!definition.repositories.some((item) => item.key === key) || config.repositoryBindings?.get(key) !== id))) {
      throw new EvaluationError(422, 'Map every pinned benchmark repository to a registered local project for task ' + task.id)
    }
    return { key, id, commit: reference.ref }
  })
  if (new Set(checkouts.map(({ id }) => id)).size !== checkouts.length) {
    throw new EvaluationError(422, 'Select a distinct registered project for each pinned benchmark repository')
  }
  return checkouts
}

function trialDefinition(definition, suite, variant) {
  const workers = definition.workers.map((worker) => {
    const override = variant.workers.find(({ worker: id }) => id === worker.id)
    return override?.model ? { ...worker, model: override.model,
      ...(override.harness ? { harness: { model: override.model } } : {}) } : worker
  })
  const workflow = definition.blueprints.find(({ id, conversational, internal }) => id === 'coding-workflow' && !conversational && !internal)
  if (suite.scopeMode === 'task' && workflow) return { definition: { ...definition, workers }, blueprintId: workflow.id }

  const worker = suite.worker ? workers.find(({ id }) => id === suite.worker) : workers.find(({ role }) => role === 'foreman')
  const stage = suite.stage
    ? workflow.stages.find(({ id }) => id === suite.stage)
    : { id: 'work', name: worker.name, worker: worker.id, kind: 'worker', gates: [] }
  const stageIds = stage.kind === 'scope' ? descendants(workflow.stages, stage.id) : new Set()
  const id = 'evaluation-' + suite.id
  const blueprint = {
    id, name: suite.name, start: stage.id, worker: stage.worker,
    stages: [{ ...stage, to: 'end', parentId: null, needs: undefined },
      ...(workflow?.stages.filter(({ id }) => id !== stage.id && stageIds.has(id)) ?? [])],
  }
  return { definition: { ...definition, workers, blueprints: [blueprint] }, blueprintId: id }
}

function benchmarkScorer(suite, task) {
  return {
    benchmark: true, method: 'judge', scopeMode: 'task',
    model: suite.correctnessScorer?.model,
    rubric: task.successCriteria,
    passingScore: 1,
    labels: [
      { value: 'pass', score: 1, description: 'The trial demonstrably satisfies the success criteria.' },
      { value: 'fail', score: 0, description: 'The criteria are unmet or supporting evidence is insufficient.' },
    ],
  }
}

function batchStatus(trials) {
  if (trials.every(({ status }) => status === 'failed')) return 'failed'
  if (trials.every(({ status }) => terminal.has(status))) return 'completed'
  if (trials.every(({ status }) => status === 'waiting' || terminal.has(status))) return 'waiting'
  return 'running'
}

function safeError(error, fallback) {
  if (error instanceof EvaluationError) return error.message
  if (typeof error?.message === 'string') return error.message.slice(0, 500)
  return fallback
}

export function openEvaluation(config, factories, threads) {
  const store = evaluationStore(join(config.dataDir, 'evaluations.sqlite'))
  const shutdown = new AbortController()
  const work = new Map()
  const completions = new Set()
  let pendingSweep = false

  function readThread(id, factoryId) {
    let thread
    try { thread = threads.get(id) } catch { throw new EvaluationError(404, 'Thread not found') }
    if ((thread.factoryId ?? 'default') !== factoryId) throw new EvaluationError(404, 'Thread not found')
    return thread
  }

  function queueScores(thread, scorer, definition, allowRetry) {
    return unitsFor(scorer, thread).map((unit) => {
      const target = unit.outputIndex ?? (unit.outputIndexes
        ? [unit.stageId, unit.outputIndexes]
        : 'task:' + thread.outputs.length)
      const key = JSON.stringify([thread.id, definition.digest, scorer.id, target])
      const previous = store.byKey(key)
      if (previous) {
        if (allowRetry && previous.status === 'failed') return store.put({
          ...previous, status: 'queued', error: undefined, evidenceVersion: thread.updatedAt,
        })
        return previous
      }
      return store.put({
        id: 'score_' + randomUUID(), kind: 'score', key, threadId: thread.id, factoryId: thread.factoryId ?? 'default',
        scorerId: scorer.id, scorerName: scorer.name, scorer,
        unit, stageId: unit.stageId, worker: unit.worker,
        status: 'queued', evidenceVersion: thread.updatedAt, createdAt: new Date().toISOString(),
      })
    })
  }

  function scheduleAutomatic(threadId) {
    let thread
    try { thread = threads.get(threadId) } catch { return }
    if (thread.status !== 'completed' || thread.mode !== 'model' || thread.benchmark) return
    const definition = threads.evaluationDefinition(thread.id)
    for (const scorer of definition.scorers ?? []) {
      const sample = createHash('sha256').update(thread.id + ':' + scorer.id).digest().readUInt32BE() / 2 ** 32 * 100
      if (sample < scorer.samplingRate) queueScores(thread, scorer, definition, false)
    }
  }

  function startWork(id, execute) {
    if (work.has(id) || work.size >= 2 || shutdown.signal.aborted) return
    const task = Promise.resolve().then(execute).catch((error) => {
      if (!shutdown.signal.aborted) console.error('Evaluation persistence failed:', error.message)
    }).finally(() => { work.delete(id); wake() })
    work.set(id, task)
  }

  async function scoreOne(record) {
    store.put({ ...record, status: 'running' })
    try {
      const thread = readThread(record.threadId, record.factoryId)
      if (thread.status !== 'completed' || thread.updatedAt !== record.evidenceVersion) {
        throw new EvaluationError(409, 'The thread changed before its evidence was scored')
      }
      const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(90_000)])
      const verdict = await evaluate(config, threads, thread, record.scorer, record.unit, signal)
      if (!shutdown.signal.aborted) store.put({ ...record, ...verdict, status: 'completed' })
    } catch (error) {
      if (!shutdown.signal.aborted) {
        store.put({ ...record, status: 'failed', error: safeError(error, 'Evaluation failed') })
      }
    }
  }

  function updateRun(batch, trials) {
    return store.put({ ...batch, status: batchStatus(trials), trials })
  }

  function refreshRun(batch) {
    const trials = batch.trials.map((trial) => {
      if (!active.has(trial.status)) return trial
      const task = batch.suite.tasks.find(({ id }) => id === trial.taskId)
      const variant = batch.suite.configurations.find(({ name }) => name === trial.configuration)
      try {
        let thread
        if (trial.threadId) {
          thread = readThread(trial.threadId, batch.factoryId)
        } else {
          thread = threads.createBenchmark({
            ...trialDefinition(batch.definition, batch.suite, variant),
            title: task.title + ' · ' + variant.name.slice(0, 30), prompt: task.prompt,
            projectId: trial.projectId, commit: trial.commit, checkouts: trial.checkouts, batchId: batch.id, trialId: trial.id,
          }, batch.factoryId)
        }
        if (thread.status === 'completed') {
          startWork(trial.id, async () => {
            let result
            try {
              const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(90_000)])
              result = { ...await evaluate(config, threads, thread, benchmarkScorer(batch.suite, task), {}, signal),
                status: 'completed' }
            } catch (error) {
              result = { status: 'failed', error: safeError(error, 'Benchmark evaluation failed') }
            }
            if (shutdown.signal.aborted) return
            const current = store.get(batch.id)
            updateRun(current, current.trials.map((row) => row.id === trial.id ? { ...row, ...result } : row))
          })
          return { ...trial, ...publicMetrics(thread), threadId: thread.id, status: 'judging' }
        }
        const error = terminal.has(thread.status) ? thread.events.findLast(({ type }) => type.endsWith('.failed'))?.message : undefined
        return { ...trial, ...(terminal.has(thread.status) ? publicMetrics(thread) : {}),
          threadId: thread.id, status: thread.status, error }
      } catch (error) {
        return { ...trial, status: 'failed', error: safeError(error, 'Could not start the benchmark trial') }
      }
    })
    if (JSON.stringify(trials) !== JSON.stringify(batch.trials)) updateRun(batch, trials)
  }

  function wake() {
    if (pendingSweep || shutdown.signal.aborted) return
    pendingSweep = true
    queueMicrotask(() => {
      pendingSweep = false
      if (shutdown.signal.aborted) return
      try {
        for (const id of completions) scheduleAutomatic(id)
        completions.clear()
        for (const batch of store.active('benchmark', 10)) refreshRun(batch)
        for (const score of store.active('score', 2)) startWork(score.id, () => scoreOne(score))
      } catch (error) {
        console.error('Could not update evaluations:', error.message)
      }
    })
  }

  const changed = ({ id, status }) => {
    if (status === 'completed') completions.add(id)
    wake()
  }
  const clock = setInterval(wake, 1_000)
  clock.unref()
  threads.changes.on('change', changed)
  for (const factory of factories.list()) {
    for (const { id, status, mode, benchmark } of threads.list(factory.id)) {
      if (status === 'completed' && mode === 'model' && !benchmark) completions.add(id)
    }
  }
  wake()

  function get(factoryId) {
    const { definition } = factories.get(factoryId)
    return {
      scorers: (definition.scorers ?? []).map(({ rubric, model, ...scorer }) => scorer),
      suites: (definition.suites ?? []).map(({ tasks, correctnessScorer, ...suite }) => ({
        ...suite, tasks: tasks.map(({ id, title, tags }) => ({ id, title, tags })),
      })),
      results: store.recent(factoryId, 'score', 150).map(publicScore),
      runs: store.recent(factoryId, 'benchmark', 25).map(publicRun),
    }
  }

  function score(factoryId, body) {
    const { definition } = factories.get(factoryId)
    const scorer = definition.scorers?.find(({ id }) => id === body.scorerId)
    if (!scorer) throw new EvaluationError(404, 'Scorer not found')
    if (typeof body.threadId !== 'string') throw new EvaluationError(400, 'Select a completed thread to evaluate')
    const thread = readThread(body.threadId, factoryId)
    if (thread.status !== 'completed') throw new EvaluationError(409, 'Only completed threads can be evaluated')
    const results = queueScores(thread, scorer, definition, true)
    if (!results.length) throw new EvaluationError(422, 'The selected scorer does not target this thread')
    wake()
    return { results: results.map(publicScore) }
  }

  function run(factoryId, body) {
    const { definition } = factories.get(factoryId)
    const suite = definition.suites?.find(({ id }) => id === body.suiteId)
    if (!suite) throw new EvaluationError(404, 'Benchmark suite not found')
    if (!suite.tasks.length) throw new EvaluationError(422, 'Add at least one benchmark task')
    if (!config.model) throw new EvaluationError(422, 'Configure a model provider to run benchmarks')
    if (store.active('benchmark', 4).length >= 4) throw new EvaluationError(429, 'Wait for an active benchmark to finish')
    const trials = suite.tasks.flatMap((task) => {
      const checkouts = benchmarkProjects(config, definition, task)
      return suite.configurations.map(({ name }) => ({
        id: 'trial_' + randomUUID(), taskId: task.id, configuration: name,
        projectId: checkouts[0]?.id ?? null, commit: checkouts[0]?.commit, checkouts, status: 'queued',
      }))
    })
    const batch = store.put({
      id: 'bench_' + randomUUID(), factoryId, suiteId: suite.id, suiteName: suite.name, kind: 'benchmark',
      status: 'queued', createdAt: new Date().toISOString(), suite, definition, trials,
    })
    wake()
    return publicRun(batch)
  }

  return {
    get, score, run,
    async close() {
      shutdown.abort()
      clearInterval(clock)
      threads.changes.off('change', changed)
      await Promise.allSettled(work.values())
      store.close()
    },
  }
}
