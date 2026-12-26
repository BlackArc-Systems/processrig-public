const profileId = /^[a-z][a-z0-9_-]{0,62}$/
const envKey = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const segment = /^[A-Za-z0-9_$-]+$/
const privateKey = /^(?:authorization|cookie|set-cookie|(?:access|refresh|bearer|id)[_-]?token|(?:client|api)[_-]?secret|api[_-]?key|password|credentials?)$/i
const jiraPath = '/rest/api/3/search/jql'

function isRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function sourceUrl(value, jira) {
  let url
  try {
    if (typeof value !== 'string' || value.length > 2_000) throw new TypeError()
    url = new URL(value)
  } catch {
    throw new Error('Event sources require a valid absolute URL')
  }
  if (url.username || url.password || url.hash || (jira && url.search) ||
      !['http:', 'https:'].includes(url.protocol) ||
      (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('Event sources require HTTPS or loopback HTTP, with credentials provided separately')
  }
  if (jira) {
    const path = url.pathname.replace(/\/+$/, '')
    url.pathname = path.endsWith(jiraPath) ? path : path + jiraPath
  }
  return url.href
}

function selector(value, fallback) {
  if (value === undefined) value = fallback
  if (value === undefined) return undefined
  if (value === '') return []
  if (typeof value !== 'string' || value.length > 160) throw new Error('Event source selectors must be dot-separated paths')
  const parts = value.split('.')
  if (parts.some((part) => !segment.test(part) || ['__proto__', 'constructor', 'prototype'].includes(part))) {
    throw new Error('Event source selectors must be dot-separated own-property paths')
  }
  return parts
}

function selectors(record, jira = false) {
  return {
    itemsPath: selector(record.itemsPath, jira ? 'issues' : ''),
    idPath: selector(record.idPath, 'id'),
    titlePath: selector(record.titlePath, jira ? 'fields.summary' : 'title'),
    promptPath: selector(record.promptPath, jira ? 'fields.description' : 'prompt'),
    revisionPath: selector(record.revisionPath),
    contextPath: selector(record.contextPath, ''),
  }
}

function envValue(env, name) {
  if (name === undefined) return ''
  if (typeof name !== 'string' || !envKey.test(name) || typeof env[name] !== 'string' ||
      !env[name].trim() || /[^\x21-\x7e]/.test(env[name])) {
    throw new Error('An event source references an invalid or missing server credential')
  }
  return env[name]
}

export function readEventSourceConfig(env) {
  let raw
  try {
    raw = JSON.parse(env.BSF_EVENT_SOURCES || '{}')
  } catch {
    throw new Error('BSF_EVENT_SOURCES must be a JSON object of named event sources')
  }
  if (!isRecord(raw) || Object.keys(raw).length > 32) throw new Error('BSF_EVENT_SOURCES requires up to 32 named event sources')
  const profiles = new Map()
  for (const [id, record] of Object.entries(raw)) {
    if (!profileId.test(id) || !isRecord(record) || !['json', 'jira'].includes(record.type)) {
      throw new Error('Event sources must be named profiles of type json or jira')
    }
    const jira = record.type === 'jira'
    const allowed = ['type', 'url', 'tokenEnv', 'revisionPath',
      ...(jira ? ['jql', 'emailEnv'] : ['itemsPath', 'idPath', 'titlePath', 'promptPath', 'contextPath'])]
    if (Object.keys(record).some((key) => !allowed.includes(key))) throw new Error('Event source profile has unsupported fields')
    const token = envValue(env, record.tokenEnv)
    const email = jira ? envValue(env, record.emailEnv) : ''
    if (email && (!token || email.includes(':'))) throw new Error('Jira basic authentication requires both email and token')
    if (jira && (typeof record.jql !== 'string' || !record.jql.trim() || record.jql.length > 4_000)) {
      throw new Error('Jira event sources require a bounded JQL query')
    }
    const authorization = email
      ? 'Basic ' + Buffer.from(email + ':' + token).toString('base64')
      : token ? 'Bearer ' + token : ''
    profiles.set(id, {
      type: record.type,
      url: sourceUrl(record.url, jira),
      authorization,
      credentials: [token, authorization, authorization.split(' ')[1]].filter(Boolean),
      jql: jira ? record.jql : null,
      ...selectors(record, jira),
    })
  }
  return profiles
}

function at(value, path) {
  if (!path) return undefined
  for (const part of path) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined
    value = value[part]
  }
  return value
}

function safeText(text, profile) {
  for (const credential of profile.credentials) text = text.replaceAll(credential, '[redacted]')
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/\bBearer +[^\s"'<>]+/gi, 'Bearer [redacted]')
}

function redact(value, profile, depth = 0) {
  if (typeof value === 'string') return safeText(value, profile)
  if (depth > 16) return '[maximum depth]'
  if (Array.isArray(value)) return value.map((item) => redact(item, profile, depth + 1))
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      safeText(key, profile), privateKey.test(key) ? '[redacted]' : redact(item, profile, depth + 1),
    ]))
  }
  return value
}

function jiraText(node, depth = 0) {
  if (depth > 16) return ''
  if (typeof node === 'string') return node
  if (!isRecord(node)) return ''
  if (typeof node.text === 'string') return node.text
  if (!Array.isArray(node.content)) return ''
  return node.content.map((child) => jiraText(child, depth + 1)).join(node.type === 'doc' ? '\n' : '')
}

function externalId(value) {
  if (Number.isSafeInteger(value)) value = String(value)
  if (typeof value !== 'string' || !value.trim() || value.length > 180 || /[\x00-\x1f\x7f]/.test(value)) return null
  return value.trim()
}

function eventFor(item, profile) {
  const sourceId = externalId(at(item, profile.idPath))
  if (!sourceId || safeText(sourceId, profile) !== sourceId) return null
  const revision = profile.revisionPath ? externalId(at(item, profile.revisionPath)) : null
  if (profile.revisionPath && (!revision || safeText(revision, profile) !== revision)) return null
  const id = revision ? JSON.stringify([sourceId, revision]) : sourceId
  const rawTitle = at(item, profile.titlePath)
  const rawPrompt = at(item, profile.promptPath)
  const title = (typeof rawTitle === 'string' ? safeText(rawTitle, profile).trim() : '').slice(0, 180) ||
    'External event ' + safeText(sourceId, profile).slice(0, 140)
  const prompt = safeText(profile.type === 'jira' ? jiraText(rawPrompt) : typeof rawPrompt === 'string' ? rawPrompt : '', profile)
    .trim().slice(0, 6_000)
  const context = JSON.stringify(redact(at(item, profile.contextPath), profile)) ?? ''
  const jiraKey = profile.type === 'jira' && typeof item?.key === 'string' && /^[A-Z][A-Z0-9_]*-\d{1,12}$/.test(item.key) &&
    safeText(item.key, profile) === item.key ? item.key : undefined
  return {
    id,
    title,
    prompt,
    context: context.length <= 6_000 ? context : context.slice(0, 5_986) + '… [truncated]',
    ...(jiraKey && { reference: { kind: 'jira', key: jiraKey, url: new URL('/browse/' + jiraKey, profile.url).href } }),
  }
}

function mappedEvents(payload, profile) {
  const items = at(payload, profile.itemsPath)
  if (!Array.isArray(items) || items.length > 250) throw new Error('Event source selector must resolve to an array with at most 250 items')
  const events = new Map()
  for (const item of items) {
    const event = eventFor(item, profile)
    if (event && !events.has(event.id)) events.set(event.id, event)
  }
  return events
}

export function mapEvents(value, mapping = {}) {
  if (!isRecord(mapping)) throw new Error('Event mapping must be an object of selectors')
  if (typeof value === 'string') {
    if (Buffer.byteLength(value) > 512 * 1024) throw new Error('Event tool output exceeded its size limit')
    try {
      value = JSON.parse(value)
    } catch {
      throw new Error('Event tool output must be JSON')
    }
  }
  return [...mappedEvents(value, { type: 'json', credentials: [], ...selectors(mapping) }).values()]
}

async function payload(fetchImpl, profile, deadline, body) {
  let response
  try {
    response = await fetchImpl(profile.url, {
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: 'application/json',
        ...(profile.authorization ? { Authorization: profile.authorization } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body && JSON.stringify(body),
      signal: deadline,
      redirect: 'error',
    })
  } catch {
    deadline.throwIfAborted()
    throw new Error('Could not connect to the configured event source')
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Event source returned HTTP ' + response.status)
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body ?? []) {
    bytes += chunk.byteLength
    if (bytes > 512 * 1024) throw new Error('Event source response exceeded its size limit')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('Event source returned invalid JSON')
  }
}

export async function pollEventSource(config, id, signal, fetchImpl = fetch) {
  const profile = config?.get(id)
  if (!profile) throw new Error('Unknown event source profile')
  const timeout = AbortSignal.timeout(20_000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  const events = new Map()
  let cursor
  for (let page = 0; page < 5; page += 1) {
    const body = profile.type === 'jira' ? {
      jql: profile.jql,
      maxResults: 50,
      fields: ['summary', 'description', 'updated', 'status', 'issuetype'],
      ...(cursor ? { nextPageToken: cursor } : {}),
    } : undefined
    const result = await payload(fetchImpl, profile, deadline, body)
    for (const [id, event] of mappedEvents(result, profile)) if (!events.has(id)) events.set(id, event)
    if (profile.type !== 'jira' || result.isLast === true || !result.nextPageToken) return [...events.values()]
    if (typeof result.nextPageToken !== 'string' || result.nextPageToken.length > 1024 || result.nextPageToken === cursor) {
      throw new Error('Jira returned an invalid pagination token')
    }
    cursor = result.nextPageToken
  }
  throw new Error('Jira returned more pages than this poll can process. Narrow the JQL query.')
}
