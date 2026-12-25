export function executionSettings(worker, defaults) {
  if (worker.model != null) return { model: worker.model, harness: { model: worker.model } }
  const inherited = defaults?.harness ?? { model: defaults?.model }
  const override = worker.harness ?? {}
  const changesType = override.type != null && override.type !== inherited.type
  const harness = changesType ? { model: inherited.model } : { ...inherited }
  for (const [key, value] of Object.entries(override)) {
    if (value !== null || key === 'reasoningLevel' || key === 'auth') harness[key] = value
  }
  return { model: harness.model, harness }
}

export function canonicalForge(value = 'github') {
  const forge = value.trim().toLowerCase()
  return forge === 'github' ? 'github.com' : forge === 'gitlab' ? 'gitlab.com' : forge
}

const referenceKey = ({ owner, name, codeForge }) => codeForge + ':' + owner + '/' + name

export function factoryRepositories(manifest) {
  const forges = (manifest.codeForges ?? []).map(canonicalForge)
  if (new Set(forges).size !== forges.length) throw new Error('factory.yaml: code forges must be unique')
  const entries = manifest.repositories.map((entry) => {
    if (!entry.codeForge && forges.length > 1) throw new Error('factory.yaml: repository codeForge is required with multiple code forges')
    const codeForge = canonicalForge(entry.codeForge ?? forges[0])
    if (forges.length && !forges.includes(codeForge)) throw new Error('factory.yaml: repository references an undeclared code forge')
    const key = referenceKey({ ...entry, codeForge })
    return { owner: entry.owner, name: entry.name, codeForge, key, deferred: entry.deferred === true }
  })
  if (new Set(entries.map(({ key }) => key)).size !== entries.length) throw new Error('factory.yaml: repository identities must be unique')
  const lookup = (reference, location) => {
    const matches = entries.filter(({ owner, name, codeForge }) => owner === reference.owner && name === reference.name &&
      (!reference.codeForge || codeForge === canonicalForge(reference.codeForge)))
    if (matches.length !== 1) throw new Error(location + ': repository reference is missing or ambiguous: ' + reference.owner + '/' + reference.name)
    return matches[0]
  }
  return { entries, lookup }
}

export function compileHooks(hooks, lookup, location) {
  return hooks.map((hook) => {
    if (hook.repository) {
      if (hook.path.startsWith('/') || hook.path.includes('\\') || hook.path.split('/').some((part) => part === '..' || part === '')) {
        throw new Error(location + ': repository hook paths must be relative paths inside the repository')
      }
      return { ...hook, repositoryKey: lookup(hook.repository, location).key }
    }
    if (!/^(?:\/|[a-zA-Z]:[\\/])/.test(hook.path)) throw new Error(location + ': a host hook path must be absolute')
    return hook
  })
}
