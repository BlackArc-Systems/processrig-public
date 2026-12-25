export function readRepositoryBindings(env, projects) {
  const value = JSON.parse(env.BSF_OFS_REPOSITORIES || '{}')
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 64) {
    throw new Error('BSF_OFS_REPOSITORIES must map OFS repository identities to registered project IDs')
  }
  return new Map(Object.entries(value).map(([key, id]) => {
    if (!/^[a-z0-9][a-z0-9.-]*:[^:/]+(?:\/[^:/]+)+$/.test(key) || typeof id !== 'string' || !Object.hasOwn(projects, id)) {
      throw new Error('BSF_OFS_REPOSITORIES contains an invalid identity or unregistered project ID')
    }
    return [key, id]
  }))
}

export function repositoryPlan(definition, workers, projectId, config, benchmark) {
  const declarations = definition.repositories ?? []
  if (benchmark?.checkouts) {
    const provided = new Set(benchmark.checkouts.map(({ key }) => key))
    if (workers.some((worker) => worker.requiredRepos?.some((key) => !provided.has(key)) ||
        worker.hooks?.some(({ repositoryKey }) => repositoryKey && !provided.has(repositoryKey)))) {
      throw new Error('Pin every required worker and hook repository in this benchmark task')
    }
    return { primary: projectId, checkouts: benchmark.checkouts }
  }
  if (!declarations.length) return { primary: projectId, checkouts: [] }
  const required = new Set(workers.flatMap((worker) => [
    ...(worker.requiredRepos ?? []),
    ...(worker.hooks ?? []).filter((hook) => hook.repositoryKey).map((hook) => hook.repositoryKey),
  ]))
  const bindings = declarations.map(({ key, deferred }) => ({ key, deferred, id: config.repositoryBindings?.get(key) }))
  if (projectId && !bindings.some(({ id }) => id === projectId)) throw new Error('Select a project declared in the factory repositories')
  const checkouts = bindings.filter(({ key, deferred, id }) =>
    required.has(key) || (!benchmark && !deferred) || (projectId && id === projectId))
  if (checkouts.some(({ id }) => !id || !Object.hasOwn(config.projects, id) ||
      (definition.projects && !definition.projects.includes(id)))) throw new Error('Register each eager or required OFS repository on the host')
  if (new Set(checkouts.map(({ id }) => id)).size !== checkouts.length) throw new Error('Each prepared OFS repository requires a distinct project ID')
  const primary = projectId ?? (!benchmark ? checkouts[0]?.id : null) ?? null
  return { primary, checkouts: checkouts.map(({ key, id }) => ({ key, id })) }
}
