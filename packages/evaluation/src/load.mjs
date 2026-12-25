const slug = /^[a-z0-9][a-z0-9_-]{0,63}$/
const projectIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/
const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m
export const maxTrials = 48

function checkUnique(array, key, message) {
  if (new Set(array.map((item) => item[key])).size !== array.length) throw new Error(message)
}

function textWithin(value, size, location) {
  if (typeof value !== 'string' || !value.trim() || value.length > size) {
    throw new Error(location + ': use nonempty text up to ' + size + ' characters')
  }
  return value.trim()
}

function repoRef(source) {
  if (typeof source !== 'string') return { ...source, ref: source.ref.toLowerCase() }
  const colon = source.indexOf(':')
  const slash = source.lastIndexOf('/')
  const at = source.lastIndexOf('@')
  return {
    codeForge: source.slice(0, colon), owner: source.slice(colon + 1, slash),
    repo: source.slice(slash + 1, at), ref: source.slice(at + 1).toLowerCase(),
  }
}

export async function loadEvaluation({ manifest, entries, read, parseYaml, validate, workers, blueprints, isCanonicalSharedId }) {
  const workflow = blueprints.find(({ id, conversational, internal }) => id === 'coding-workflow' && !conversational && !internal)
  const stages = new Map((workflow?.stages ?? []).map((stage) => [stage.id, stage]))
  const workerIds = new Set(workers.map((worker) => worker.id))
  const scorers = []
  const suites = []
  const scorerDefaults = manifest.scorerDefaults ?? {}
  for (const entry of await entries('scorers')) {
    if (!entry.isDirectory()) continue
    const file = 'scorers/' + entry.name + '/scorer.md'
    if (!(slug.test(entry.name) || isCanonicalSharedId(entry.name)) || scorers.length >= 32) {
      throw new Error(file + ': invalid scorer ID or too many scorers')
    }
    const source = await read(file)
    const match = frontmatter.exec(source)
    if (match?.index !== 0) throw new Error(file + ': YAML frontmatter is required')
    const data = parseYaml(match[1], file)
    validate('scorer', data, file)
    const runner = data.runner ?? scorerDefaults.runner
    const secrets = data.secrets ?? scorerDefaults.secrets
    const mcp = data.mcpServers ?? scorerDefaults.mcpServers
    if (data.extends || runner || secrets?.length || (mcp && Object.keys(mcp).length)) {
      throw new Error(file + ': scorer inheritance, custom runners, secrets, and MCP servers are unsupported')
    }
    const method = data['x-blackarc']?.method ?? 'judge'
    if (!['judge', 'verification'].includes(method)) throw new Error(file + ': unsupported scorer method')
    const rubric = textWithin(source.slice(match[0].length), 20_000, file)
    if (data.workers?.some((id) => !workerIds.has(id)) || data.stages?.some((id) => !stages.has(id))) {
      throw new Error(file + ': scorer target must be a local worker or blueprint stage')
    }
    checkUnique(data.labels, 'value', file + ': scorer labels must be unique')
    if (data.labels.length > 32 || !data.labels.some(({ score }) => score >= data.passingScore) ||
        !data.labels.some(({ score }) => score < data.passingScore)) {
      throw new Error(file + ': labels must include passing and failing scores')
    }
    const { name, description, stages: stageIds, workers: targetWorkers, scopeMode, labels, passingScore } = data
    scorers.push({ id: entry.name, name, description, stages: stageIds, workers: targetWorkers, scopeMode,
      labels: labels.map(({ value, score, description }) => ({ value, score, description })),
      passingScore, samplingRate: data.samplingRate ?? 100, method, model: data.model ?? scorerDefaults.model, rubric })
  }

  for (const entry of await entries('benchmarks')) {
    if (!entry.isDirectory()) continue
    const base = 'benchmarks/' + entry.name + '/'
    const file = base + 'suite.yaml'
    if (!slug.test(entry.name) || suites.length >= 24) throw new Error(file + ': invalid suite ID or too many benchmarks')
    const data = parseYaml(await read(file), file)
    validate('benchmark-suite', data, file)
    if (data.worker && !workerIds.has(data.worker)) throw new Error(file + ': unknown benchmark worker')
    if (data.stage && !stages.has(data.stage)) throw new Error(file + ': benchmark stage must be a local blueprint stage')
    if (data.correctnessScorer?.runner) throw new Error(file + ': benchmark scorer runners are unsupported')
    const configurations = data.configurations ?? [{ name: 'baseline' }]
    checkUnique(configurations, 'name', file + ': benchmark configuration names must be unique')
    for (const variant of configurations) {
      const overrides = variant.workers ?? []
      checkUnique(overrides, 'worker', file + ': a worker can only be overridden once per configuration')
      for (const override of overrides) {
        if (!workerIds.has(override.worker)) throw new Error(file + ': unknown benchmark override worker')
        if (override.harness && (override.harness.type !== 'processrig' || override.harness.auth)) {
          throw new Error(file + ': benchmark harness overrides must use the built-in processrig harness without separate auth')
        }
      }
    }
    const tasks = []
    const filenames = (await entries(base + 'tasks')).filter((item) => item.isFile() && item.name.endsWith('.yaml'))
    const listed = data.tasks ?? []
    if (listed.some((id) => !slug.test(id)) || filenames.length !== listed.length ||
        filenames.some(({ name }) => !listed.includes(name.slice(0, -5)))) {
      throw new Error(file + ': task files and listed task IDs must match')
    }
    if (configurations.length * listed.length > maxTrials || configurations.length > 12) {
      throw new Error(file + ': suite exceeds the benchmark matrix limit')
    }
    for (const id of listed) {
      const path = base + 'tasks/' + id + '.yaml'
      const task = parseYaml(await read(path), path)
      validate('benchmark-task', task, path)
      const projectId = task['x-blackarc']?.projectId
      if (projectId !== undefined && (typeof projectId !== 'string' || !projectIdPattern.test(projectId))) {
        throw new Error(path + ': invalid local benchmark project ID')
      }
      const refs = task.startingRepoRefs ?? []
      if (refs.length > 8 || (projectId !== undefined && !refs.length)) {
        throw new Error(path + ': a local benchmark project requires a pinned repository ref, with up to eight repositories')
      }
      const repositories = refs.map(repoRef)
      if (new Set(repositories.map(({ codeForge, owner, repo }) => [codeForge, owner, repo].join('/'))).size !== repositories.length) {
        throw new Error(path + ': a benchmark cannot pin a repository twice')
      }
      tasks.push({ id, projectId, refs: repositories,
        title: textWithin(task.title, 140, path), prompt: textWithin(task.prompt, 12_000, path),
        successCriteria: textWithin(task.successCriteria, 16_000, path), tags: task.tags ?? [] })
    }
    const { name, description, worker, stage, scopeMode } = data
    const correctnessScorer = { model: data.correctnessScorer?.model ?? scorerDefaults.model }
    suites.push({ id: entry.name, name, description, worker, stage, scopeMode, correctnessScorer, tasks,
      configurations: configurations.map(({ name, workers }) => ({ name, workers: (workers ?? []).map(({ worker, model, harness }) =>
        ({ worker, model: model ?? harness?.model, ...(harness ? { harness: harness.type } : {}) })) })) })
  }
  checkUnique(scorers, 'name', 'Scorer names must be unique across the factory')
  checkUnique(suites, 'name', 'Benchmark suite names must be unique across the factory')
  return { scorers, suites }
}
