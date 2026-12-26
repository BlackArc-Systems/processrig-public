import { basename } from 'node:path'
import { openCredentialFile, validKey } from './credential-file.mjs'
import { ProviderCredentialError } from './provider-credentials.mjs'
import { normalizeGitHubDestinations, validGitHubToken } from '../../../../packages/github-delivery/src/index.mjs'
import { pollEventSource, readEventSourceConfig } from '../../../../packages/event-sources/src/index.mjs'

const jiraId = 'jira-factory'

function jiraProfiles({ site, jql, email, token }) {
  let url
  try { url = new URL(site) } catch {}
  if (!url || url.protocol !== 'https:' || !/^[a-z0-9-]+\.atlassian\.net$/i.test(url.hostname) ||
      url.origin !== site || !/^[^\s:@]+@[^\s:@]+$/.test(email ?? '') || !validKey(token) ||
      [site, jql, email].some((value) => typeof value !== 'string' || value.includes(token))) {
    throw new ProviderCredentialError(400, 'Provide a Jira Cloud site, account email, API token, and JQL filter')
  }
  try {
    return readEventSourceConfig({
      BSF_EVENT_SOURCES: JSON.stringify({ [jiraId]: { type: 'jira', url: site, jql, emailEnv: 'EMAIL', tokenEnv: 'TOKEN' } }),
      EMAIL: email, TOKEN: token,
    })
  } catch {
    throw new ProviderCredentialError(400, 'Enter a valid Jira Cloud connection and a nonempty JQL query')
  }
}

function isObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function checkedDestinations(value, projects) {
  try {
    return normalizeGitHubDestinations(value, projects)
  } catch {
    throw new ProviderCredentialError(400, 'Map registered projects to GitHub owner/repository names and valid base branches')
  }
}

export async function openIntegrationSettings(config) {
  const file = await openCredentialFile(config.dataDir, 'integration-credentials.json', 'BlackArc integration credentials v1')
  const envComposio = config.composio
  const envGitHub = config.githubDefaults ?? config.github
  const envSources = new Map(config.eventSources)
  let saved = file.value ?? {}
  if (!isObject(saved) || (saved.composio !== undefined && !validKey(saved.composio)) ||
      (saved.githubToken !== undefined && !validGitHubToken(saved.githubToken)) ||
      (saved.githubDestinations !== undefined && !isObject(saved.githubDestinations))) {
    throw new Error('Integration credential vault has invalid records')
  }

  function githubDestinations(state) {
    if (!state.githubDestinations) return new Map(envGitHub?.destinations)
    const registered = Object.fromEntries(Object.entries(state.githubDestinations).filter(([id]) => Object.hasOwn(config.projects, id)))
    return checkedDestinations(registered, config.projects)
  }

  function activate() {
    config.composio = saved.composio ? { ...envComposio, apiKey: saved.composio } : envComposio
    const destinations = githubDestinations(saved)
    const token = saved.githubToken ?? envGitHub?.token
    config.github = token && destinations.size ? { token, destinations } : null
    config.eventSources = new Map([...envSources, ...(saved.jira ? jiraProfiles(saved.jira) : [])])
  }

  function list() {
    return {
      composio: {
        configured: Boolean(config.composio?.apiKey),
        credential: saved.composio ? 'managed' : envComposio?.apiKey ? 'environment' : null,
      },
      github: {
        configured: Boolean(config.github),
        credential: saved.githubToken ? 'managed' : envGitHub?.token ? 'environment' : null,
        managedMappings: Boolean(saved.githubDestinations),
        destinations: [...githubDestinations(saved)].map(([projectId, mapping]) => ({ projectId, ...mapping })),
        projects: Object.entries(config.projects).map(([id, path]) => ({ id, name: basename(path) || id })),
      },
      jira: {
        id: jiraId, configured: Boolean(config.eventSources.get(jiraId)?.type === 'jira'), managed: Boolean(saved.jira),
        ...(saved.jira && { site: saved.jira.site, jql: saved.jira.jql, matched: saved.jira.matched }),
      },
    }
  }

  let pending = Promise.resolve()
  function update(operation) {
    const task = pending.then(async () => {
      const next = { ...saved }
      await operation(next)
      const secrets = [next.composio, envComposio?.apiKey, next.githubToken, envGitHub?.token].filter(Boolean)
      for (const [id, { repo, base }] of githubDestinations(next)) {
        if (secrets.some((secret) => [id, repo, base].some((value) => value.includes(secret)))) {
          throw new ProviderCredentialError(400, 'A GitHub destination cannot contain a credential')
        }
      }
      try {
        await file.save(next)
      } catch {
        throw new ProviderCredentialError(503, 'Could not save integration settings')
      }
      saved = next
      activate()
      return list()
    })
    pending = task.catch(() => {})
    return task
  }

  function put(kind, body) {
    return update(async (next) => {
      if (!isObject(body)) throw new ProviderCredentialError(400, 'Provide integration settings')
      if (kind === 'composio') {
        if (Object.keys(body).length !== 1 || !validKey(body.apiKey) || !Object.hasOwn(body, 'apiKey')) {
          throw new ProviderCredentialError(400, 'Enter a valid Composio API key')
        }
        next.composio = body.apiKey
      } else if (kind === 'jira') {
        const site = typeof body.site === 'string' ? body.site.trim().replace(/\/$/, '') : ''
        const jql = typeof body.jql === 'string' ? body.jql.trim() : ''
        const email = typeof body.email === 'string' && body.email.trim() ? body.email.trim() : next.jira?.email
        const token = typeof body.token === 'string' && body.token.trim() ? body.token.trim() : next.jira?.token
        const connection = { site, jql, email, token }
        const profiles = jiraProfiles(connection)
        try {
          const events = await pollEventSource(profiles, jiraId, AbortSignal.timeout(12_000))
          next.jira = { ...connection, matched: events.length }
        } catch {
          throw new ProviderCredentialError(422, 'Jira search failed. Check the site, token permissions, and JQL filter.')
        }
      } else if (kind === 'github') {
        const fields = Object.keys(body)
        if (!fields.length || fields.some((field) => !['token', 'destinations'].includes(field))) {
          throw new ProviderCredentialError(400, 'Provide a GitHub token or project destinations')
        }
        if (body.token === null) delete next.githubToken
        else if (Object.hasOwn(body, 'token')) {
          if (!validGitHubToken(body.token)) throw new ProviderCredentialError(400, 'Enter a valid GitHub token')
          next.githubToken = body.token
        }
        if (body.destinations === null) delete next.githubDestinations
        else if (Object.hasOwn(body, 'destinations')) {
          next.githubDestinations = Object.fromEntries(checkedDestinations(body.destinations, config.projects))
        }
      }
    })
  }

  function remove(kind) {
    return update((next) => {
      if (kind === 'composio') delete next.composio
      else if (kind === 'jira') delete next.jira
      else if (kind === 'github') {
        delete next.githubToken
        delete next.githubDestinations
      }
    })
  }

  activate()
  return { list, put, remove }
}
