import { isLifecycleOnly } from '../../../packages/automation/src/lifecycle.mjs'
import { loadMcpTools, normalizeMcpBindings } from '../../../packages/mcp-tools/src/index.mjs'
import { openProviderCredentials, ProviderCredentialError } from './services/provider-credentials.mjs'
import { openIntegrationSettings } from './services/integration-settings.mjs'
import { createAutomationScheduler } from './services/automations.mjs'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, extname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { publicProviders, resolveModel, safeCatalog, validModelId } from '../../../packages/model-providers/src/config.mjs'
import { discoverModels } from '../../../packages/model-providers/src/index.mjs'
import { createComposioAuthLink, listComposioAccounts, composioReadTools } from '../../../packages/composio/src/index.mjs'
import { openRunStore } from '../../../packages/run-store/src/index.mjs'
import { openFactories } from './services/factories.mjs'
import { readConfig, root } from './config.mjs'
import { createThreads, HttpError } from './services/threads.mjs'
import { ArtifactReviewError } from './services/artifact-review.mjs'
import { authenticateWebhook, matchWebhook, networkAllows, runnerUnavailable, supportsWebhook, webhookContext } from '../../../packages/factory-policy/src/index.mjs'
import { EvaluationError, openEvaluation } from '../../../packages/evaluation/src/index.mjs'
import { isFactorySourcePath } from '../../../packages/ofs-loader/src/source-paths.mjs'

const apiPrefix = '/api/v1'
const cookieName = 'bsf_session'
const lifetimeSeconds = 12 * 60 * 60
const maxBody = 64 * 1024
const mediaTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.ico', 'image/x-icon'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
])

function json(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(payload))
}

async function readJsonBytes(request, limit = maxBody) {
  const type = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase()
  if (type !== 'application/json') throw new HttpError(415, 'Submit an application/json body')
  if (Number(request.headers['content-length']) > limit) throw new HttpError(413, 'Request body is too large')
  const chunks = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.byteLength
    if (size > limit) throw new HttpError(413, 'Request body is too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function parseBody(bytes) {
  let body
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Request body must be a JSON object')
  return body
}

async function readBody(request, limit) {
  return parseBody(await readJsonBytes(request, limit))
}

function cookieSession(request) {
  return /(?:^|;\s*)bsf_session=([a-zA-Z0-9_-]{43})(?:;|$)/.exec(request.headers.cookie || '')?.[1]
}

function sessionCookie(sessionId, secure) {
  return [
    cookieName + '=' + (sessionId ?? ''),
    'HttpOnly', 'SameSite=Strict', 'Path=/',
    'Max-Age=' + (sessionId ? lifetimeSeconds : 0),
    ...(secure ? ['Secure'] : []),
  ].join('; ')
}

function hash(value) {
  return createHash('sha256').update(value).digest()
}

function requestHost(request, tokenRequired) {
  const authority = request.headers.host
  if (!authority || !/^(?:[a-z0-9._-]+|\[[a-f0-9:]+\])(?::\d{1,5})?$/i.test(authority)) {
    throw new HttpError(400, 'Invalid Host header')
  }
  let host
  try {
    host = new URL('http://' + authority)
  } catch {
    throw new HttpError(400, 'Invalid Host header')
  }
  if (!tokenRequired && !['localhost', '127.0.0.1', '[::1]'].includes(host.hostname)) {
    throw new HttpError(403, 'This factory accepts requests through a loopback host')
  }
  return authority
}

function enforceOrigin(request, authority) {
  if (request.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'Cross-site requests are blocked')
  const origin = request.headers.origin
  if (!origin) return
  try {
    const url = new URL(origin)
    if (['http:', 'https:'].includes(url.protocol) && url.origin === origin &&
        new URL(url.protocol + '//' + authority).origin === origin) return
  } catch {
    // Malformed origins use the same response as other cross-origin requests.
  }
  throw new HttpError(403, 'Cross-origin requests are blocked')
}

async function serveWeb(request, response, webDir, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') throw new HttpError(405, 'Method not allowed')
  const path = resolve(webDir, '.' + (pathname === '/' ? '/index.html' : pathname))
  const type = mediaTypes.get(extname(path))
  if (!path.startsWith(webDir + sep) || !type) throw new HttpError(404, 'File not found')
  const file = await readFile(path).catch((error) => {
    if (error.code !== 'ENOENT' && error.code !== 'EISDIR') throw error
    if (pathname === '/') throw new HttpError(503, 'Build the web console with npm run build')
    throw new HttpError(404, 'File not found')
  })
  response.writeHead(200, {
    'Content-Type': type,
    'Content-Length': file.byteLength,
    'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  })
  response.end(request.method === 'HEAD' ? undefined : file)
}

function factorySummary(definition, config, factoryId) {
  return {
    ...definition,
    blueprints: definition.blueprints.filter((blueprint) => !blueprint.internal),
    runners: (definition.runners ?? []).map((runner) => {
      const unavailableReason = runnerUnavailable(runner, config)
      return { ...runner, available: !unavailableReason, unavailableReason }
    }),
    webhooks: (definition.webhooks ?? []).map((webhook) => ({
      ...webhook, configured: supportsWebhook(webhook) && Boolean(config.webhookSecrets?.has(webhook.secretName)),
      path: `${apiPrefix}/webhooks/${factoryId}/${webhook.id}`,
    })),
    workers: definition.workers.map((worker) => {
      try {
        const selection = resolveModel(config.model, worker)
        return { ...worker, model: selection?.model || worker.model, provider: selection?.profile.id ?? worker.provider,
          modelConfigured: Boolean(selection?.profile.configured) }
      } catch (error) {
        return { ...worker, model: null, modelConfigured: false, modelError: error.message }
      }
    }),
    projects: Object.entries(config.projects).filter(([id]) =>
      (definition.projects?.includes(id) ?? true) &&
      (!definition.repositories?.length || definition.repositories.some(({ key }) => config.repositoryBindings?.get(key) === id)))
      .map(([id, path]) => ({ id, name: basename(path) || id })),
    mode: config.model ? 'model' : 'demo',
    authEnabled: Boolean(config.token),
    codingTemplateConfigured: Boolean(config.codingTemplateDir),
    specDriven: definition.blueprints.some((blueprint) => blueprint.specDriven),
    verification: Boolean(config.remoteRunner || config.runnerImage || definition.runners?.some((runner) => !runnerUnavailable(runner, config))),
    runner: config.remoteRunner ? 'remote' : config.runnerImage || definition.runners?.some((runner) => !runnerUnavailable(runner, config)) ? 'local' : null,
    availableHttpTools: [...(config.httpTools?.keys() ?? [])],
    composioConfigured: Boolean(config.composio),
    composioTools: composioReadTools,
  }
}

export async function startServer(config = readConfig()) {
  await mkdir(config.dataDir, { recursive: true, mode: 0o700 })
  const store = openRunStore(join(config.dataDir, 'runtime.sqlite'))
  let factories
  let credentials
  let integrations
  try {
    factories = await openFactories(config.dataDir, config.factoryDir, join(root, 'factories/minimal'), config.sharedSources, config.codingTemplateDir)
    credentials = await openProviderCredentials(config.dataDir, config.model, (model) => { config.model = model })
    integrations = await openIntegrationSettings(config)
  }
  catch (error) { store.close(); throw error }
  const threads = createThreads(config, factories, store)
  let evaluations
  try {
    evaluations = openEvaluation(config, factories, threads)
  } catch (error) {
    await threads.close()
    store.close()
    throw error
  }

  function trigger(factoryId, id, context = '', key, evidence) {
    const { definition } = factories.get(factoryId)
    const automation = definition.automations?.find((item) => item.id === id && item.enabled)
    if (!automation) throw new HttpError(404, 'Enabled automation not found')
    if (isLifecycleOnly(automation)) throw new HttpError(400, 'This automation runs when its lifecycle event fires')
    if (typeof context !== 'string' || context.length > 3000) throw new HttpError(400, 'Automation context must be up to 3,000 characters')
    const prompt = automation.prompt + (context.trim() ? '\n\nTrigger context:\n' + context.trim() : '')
    return threads.create({ title: automation.name.slice(0, 180), prompt,
      blueprintId: automation.blueprintId, projectId: automation.projectId }, factoryId, key, evidence,
    { automation: true, workerOverride: automation.workerOverride })
  }

  async function receiveWebhook(request, response, factoryId, id, query) {
    const { definition } = factories.get(factoryId)
    const webhook = definition.webhooks?.find((source) => source.id === id && source.enabled)
    if (!webhook) throw new HttpError(404, 'Enabled webhook not found')
    const secret = config.webhookSecrets?.get(webhook.secretName)
    if (!secret || !supportsWebhook(webhook)) throw new HttpError(503, 'Webhook authentication is not configured')
    const raw = await readJsonBytes(request)
    if (!authenticateWebhook(webhook, request.headers, query, raw, secret)) throw new HttpError(401, 'Webhook authentication failed')
    const payload = parseBody(raw)
    const idHeader = webhook.deliveryIdHeader ?? (webhook.signatureScheme === 'github' ? 'x-github-delivery' : null)
    const delivery = idHeader && request.headers[idHeader]
    if (idHeader && (typeof delivery !== 'string' || !/^[\x21-\x7e]{1,160}$/.test(delivery))) {
      throw new HttpError(400, 'Provide a valid webhook delivery ID')
    }
    const identity = hash(webhook.authMode === 'signature' ? raw : delivery || raw).toString('hex')
    const context = webhookContext(webhook, payload, config.webhookSecrets.values())
    const matches = definition.automations.filter((rule) => rule.enabled && matchWebhook(rule, id, payload))
    const created = []
    for (const rule of matches) {
      const key = JSON.stringify([factoryId, rule.id, 'webhook', id, identity])
      if (store.byAutomation(key)) continue
      if (store.list(factoryId).filter(({ status }) => status === 'queued' || status === 'running').length >= 100) {
        throw new HttpError(429, 'The factory queue is full')
      }
      const thread = trigger(factoryId, rule.id, '', key, { context, source: id })
      created.push(thread.id)
      store.recordAudit(factoryId, 'webhook.dispatched', 'Webhook started an automation', { source: id, automation: rule.id, threadId: thread.id })
    }
    return json(response, 202, { matched: matches.length, created })
  }

  const scheduler = createAutomationScheduler({
    config, factories, threads, store,
    pollMcp: async (definition, selection, args, signal) => {
      const separator = selection.indexOf('/')
      const profile = selection.slice(0, separator)
      const toolName = selection.slice(separator + 1)
      if (separator < 1 || !definition.mcp?.[profile]?.includes(toolName) ||
          !networkAllows([definition.governance?.networkPolicy], config.mcp?.get(profile)?.url)) {
        throw new Error('The selected MCP tool is not approved by this factory')
      }
      const client = await loadMcpTools(config.mcp, { [profile]: [toolName] }, signal)
      try {
        const tool = client.tools.find((candidate) => candidate.toolName === toolName && candidate.readOnly)
        if (!tool) throw new Error('Scheduled MCP tools must declare read-only behavior')
        return await tool.execute(args, signal)
      } finally { await client.close() }
    },
  })
  const tokenHash = config.token && hash(config.token)
  const sessions = new Map()
  const streams = new Map()

  const validToken = (value) => Boolean(
    tokenHash && typeof value === 'string' && timingSafeEqual(hash(value), tokenHash)
  )

  function validSession(id, now = Date.now()) {
    return (sessions.get(id) ?? 0) > now
  }

  function writeEvent(response, event, data) {
    if (!response.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n')) {
      response.destroy()
    }
  }

  function broadcast(change) {
    for (const [response, sessionId] of streams) {
      if (sessionId && !validSession(sessionId)) response.end()
      else writeEvent(response, 'change', change)
    }
  }

  threads.changes.on('change', broadcast)
  const heartbeat = setInterval(() => {
    const now = Date.now()
    for (const [id, expiresAt] of sessions) {
      if (expiresAt <= now) sessions.delete(id)
    }
    for (const [response, sessionId] of streams) {
      if (sessionId && !validSession(sessionId, now)) response.end()
      else if (!response.write(': heartbeat\n\n')) response.destroy()
    }
  }, 15_000)
  heartbeat.unref()

  async function handle(request, response) {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    const authority = requestHost(request, tokenHash)
    if (!request.url?.startsWith('/') || request.url.startsWith('//')) throw new HttpError(400, 'Invalid request URL')
    const url = new URL(request.url, 'http://factory.local')
    let pathname
    try {
      pathname = decodeURIComponent(url.pathname)
      if (/[\x00-\x1f\\]/.test(pathname)) throw new Error()
    } catch {
      throw new HttpError(400, 'Invalid request path')
    }
    const method = request.method
    if (pathname === '/healthz' && method === 'GET') return json(response, 200, { ok: true })
    if (pathname !== '/api' && !pathname.startsWith('/api/')) {
      return serveWeb(request, response, config.webDir, pathname)
    }
    response.setHeader('Cache-Control', 'no-store')
    enforceOrigin(request, authority)
    const webhookRoute = /^\/api\/v1\/webhooks\/([a-z][a-z0-9-]{0,39})\/([A-Za-z0-9][A-Za-z0-9_-]{0,59})$/.exec(pathname)
    if (webhookRoute && method === 'POST') return receiveWebhook(request, response, webhookRoute[1], webhookRoute[2], url.searchParams)

    if (pathname === apiPrefix + '/session' && method === 'POST') {
      const body = await readBody(request)
      if (!validToken(body.token)) throw new HttpError(401, 'Invalid operator token')
      const previous = cookieSession(request)
      if (previous) sessions.delete(previous)
      if (sessions.size >= 256) sessions.delete(sessions.keys().next().value)
      const sessionId = randomBytes(32).toString('base64url')
      sessions.set(sessionId, Date.now() + lifetimeSeconds * 1000)
      response.setHeader('Set-Cookie', sessionCookie(sessionId, config.secureCookie))
      return json(response, 200, { ok: true })
    }
    if (pathname === apiPrefix + '/session' && method === 'DELETE') {
      const sessionId = cookieSession(request)
      if (sessionId) {
        sessions.delete(sessionId)
        for (const [stream, id] of streams) {
          if (id === sessionId) stream.end()
        }
      }
      response.setHeader('Set-Cookie', sessionCookie(null, config.secureCookie))
      return json(response, 200, { ok: true })
    }

    const sessionId = cookieSession(request)
    const bearer = /^Bearer (.+)$/i.exec(request.headers.authorization ?? '')?.[1]
    const bearerAuthorized = validToken(bearer)
    if (tokenHash && !bearerAuthorized && !validSession(sessionId)) throw new HttpError(401, 'Sign in with your operator token')
    const factoryId = url.searchParams.get('factory') || 'default'
    if (pathname === apiPrefix + '/factory-audit' && method === 'GET') {
      factories.get(factoryId)
      return json(response, 200, { events: store.audit(factoryId) })
    }
    if (pathname === apiPrefix + '/evaluations' && method === 'GET') return json(response, 200, evaluations.get(factoryId))
    if (pathname === apiPrefix + '/evaluations/scores' && method === 'POST') {
      return json(response, 202, await evaluations.score(factoryId, await readBody(request)))
    }
    if (pathname === apiPrefix + '/evaluations/benchmarks' && method === 'POST') {
      return json(response, 202, await evaluations.run(factoryId, await readBody(request)))
    }
    if (pathname === apiPrefix + '/integration-settings' && method === 'GET') {
      return json(response, 200, integrations.list())
    }
    const integrationPath = /^\/api\/v1\/integration-settings\/(composio|github|jira)$/.exec(pathname)
    if (integrationPath) {
      if (method === 'PUT') return json(response, 200, await integrations.put(integrationPath[1], await readBody(request)))
      if (method === 'DELETE') return json(response, 200, await integrations.remove(integrationPath[1]))
    }
    if (pathname === apiPrefix + '/provider-credentials') {
      if (method === 'GET') return json(response, 200, credentials.list())
      if (method === 'POST') return json(response, 201, await credentials.put(await readBody(request)))
    }
    const credentialPath = /^\/api\/v1\/provider-credentials\/([a-z][a-z0-9-]{0,39})$/.exec(pathname)
    if (credentialPath) {
      if (method === 'PUT') {
        const body = await readBody(request)
        return json(response, 200, await credentials.put({ id: credentialPath[1], apiKey: body.apiKey }))
      }
      if (method === 'DELETE') return json(response, 200, await credentials.remove(credentialPath[1]))
    }
    if (pathname === apiPrefix + '/providers' && method === 'GET') return json(response, 200, publicProviders(config.model))
    const discovery = /^\/api\/v1\/providers\/([a-z][a-z0-9-]{0,39})\/discover$/.exec(pathname)
    if (discovery && method === 'POST') {
      await readBody(request)
      const profile = config.model?.profiles.get(discovery[1])
      if (!profile) throw new HttpError(404, 'Model provider not found')
      if (!profile.configured) throw new HttpError(422, 'Set the credentials for this provider on the host')
      try {
        const models = await discoverModels(profile, AbortSignal.timeout(15000))
        return json(response, 200, { models: safeCatalog(config.model, models) })
      }
      catch (error) { throw new HttpError(502, 'Model discovery failed. ' + error.message) }
    }
    if (pathname === apiPrefix + '/factory' && method === 'GET') {
      const { definition, editable, revision } = factories.get(factoryId)
      return json(response, 200, { id: factoryId, editable, revision, ...factorySummary(definition, config, factoryId), automations: scheduler.list(factoryId) })
    }
    if (pathname === apiPrefix + '/factories') {
      if (method === 'GET') return json(response, 200, { factories: factories.list() })
      if (method === 'POST') {
        const factory = await factories.create(await readBody(request, 640 * 1024))
        store.recordAudit(factory.id, 'factory.created', 'Factory created', { revision: factories.get(factory.id).revision })
        return json(response, 201, factory)
      }
    }
    const factoryRoute = /^\/api\/v1\/factories\/([a-z][a-z0-9-]{0,39})\/(source|models|connections|mcp|auth-link|automation-options|automations\/.*)$/.exec(pathname)
    if (factoryRoute) {
      const [, id, operation] = factoryRoute
      const { definition } = factories.get(id)
      const automation = /^automations\/((?:@[^/]+\/)?[^/]+)(?:\/(run|trigger))?$/.exec(operation)
      const [, automationId, automationAction] = automation ?? []
      if (operation.startsWith('automations/') && (!automationId ||
          !isFactorySourcePath('automations/' + automationId + '/automation.md'))) throw new HttpError(404, 'Invalid automation path')
      if (operation === 'mcp' && method === 'GET') {
        return json(response, 200, { bindings: definition.mcp, profiles: [...(config.mcp?.values() ?? [])].map((profile) => ({
          id: profile.id, tools: [...profile.tools], writeTools: [...profile.allowWrites],
        })) })
      }
      if (operation === 'mcp' && method === 'PUT') {
        const body = await readBody(request)
        let bindings
        try { bindings = normalizeMcpBindings(body.bindings) }
        catch (error) { throw new HttpError(400, error.message) }
        for (const [profile, names] of Object.entries(bindings)) {
          if (names.some((name) => !config.mcp?.get(profile)?.tools.has(name))) {
            throw new HttpError(422, 'Select tools explicitly allowed by the MCP profile')
          }
        }
        return json(response, 200, await factories.saveMcp(id, bindings, body.revision))
      }
      if (operation === 'automation-options' && method === 'GET') {
        const tools = [
          ...(definition.customTools ?? []).filter((tool) => config.httpTools?.get(tool)?.automationSafe).map((tool) => ({ kind: 'http', tool })),
          ...(definition.composio ?? []).filter(() => config.composio).map(({ slug }) => ({ kind: 'composio', tool: slug })),
          ...Object.entries(definition.mcp ?? {}).filter(([profile]) => config.mcp?.has(profile))
            .flatMap(([profile, names]) => names.map((name) => ({ kind: 'mcp', tool: profile + '/' + name }))),
        ]
        const targets = factories.list().map(({ id, name }) => {
          const definition = factories.get(id).definition
          return { id, name, blueprints: definition.blueprints.filter(({ internal }) => !internal)
            .map(({ id, name }) => ({ id, name })), projects: factorySummary(definition, config, id).projects }
        })
        return json(response, 200, { sources: [...(config.eventSources?.keys() ?? [])], tools, targets })
      }
      if (automationId && !automationAction && method === 'PUT') {
        const result = await factories.saveAutomation(id, automationId, await readBody(request))
        scheduler.tick()
        return json(response, 200, result)
      }
      if (automationId && !automationAction && method === 'PATCH') {
        const result = await factories.updateAutomation(id, automationId, await readBody(request))
        scheduler.tick()
        return json(response, 200, result)
      }
      if (operation === 'models' && method === 'PUT') {
        const body = await readBody(request)
        const profile = config.model?.profiles.get(body.providerId)
        if (!profile?.configured || !validModelId(body.model) || body.model === 'auto' ||
          [...config.model.profiles.values()].some(({ apiKey }) => apiKey && body.model.includes(apiKey))) {
          throw new HttpError(400, 'Select an available provider and a valid model ID')
        }
        return json(response, 200, await factories.assignModel(id, body))
      }
      if (operation === 'source' && method === 'GET') return json(response, 200, await factories.source(id))
      if (operation === 'source' && method === 'PUT') {
        const result = await factories.update(id, await readBody(request, 640 * 1024))
        store.recordAudit(id, 'factory.source.saved', 'Factory source revision activated', { revision: result.revision })
        scheduler.tick()
        return json(response, 200, result)
      }
      if (operation === 'connections' && method === 'GET') {
        const ids = [...new Set((definition.composio ?? []).map(({ connectedAccountId }) => connectedAccountId))]
        const accounts = ids.length && config.composio ? await listComposioAccounts(config.composio, ids, AbortSignal.timeout(20_000)) : []
        return json(response, 200, { configured: Boolean(config.composio), tools: composioReadTools, accounts })
      }
      if (operation === 'auth-link' && method === 'POST') {
        if (!config.composio) throw new HttpError(503, 'Configure BSF_COMPOSIO_API_KEY to create connection links')
        return json(response, 201, await createComposioAuthLink(config.composio, await readBody(request), AbortSignal.timeout(20_000)))
      }
      if (automationAction === 'run' && method === 'POST') {
        await readBody(request)
        return json(response, 200, await scheduler.run(id, automationId))
      }
      if (automationAction === 'trigger' && method === 'POST') {
        if (!tokenHash) throw new HttpError(403, 'Set BSF_TOKEN to enable authenticated trigger intake')
        const { context, eventId } = await readBody(request)
        if (eventId !== undefined && (typeof eventId !== 'string' || !/^[\w.-]{1,120}$/.test(eventId))) {
          throw new HttpError(400, 'Invalid automation event ID')
        }
        const key = eventId && JSON.stringify([id, automationId, 'event', eventId])
        return json(response, 201, trigger(id, automationId, context, key))
      }
      throw new HttpError(405, 'Method not allowed')
    }
    if (pathname === apiPrefix + '/threads') {
      factories.get(factoryId)
      if (method === 'GET') return json(response, 200, { threads: threads.list(factoryId) })
      if (method === 'POST') return json(response, 201, threads.create(await readBody(request, 384 * 1024), factoryId))
    }
    if (pathname === apiPrefix + '/events' && method === 'GET') {
      if (streams.size >= 128) throw new HttpError(503, 'Too many live connections')
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      })
      response.on('close', () => streams.delete(response))
      streams.set(response, !tokenHash || bearerAuthorized ? null : sessionId)
      return writeEvent(response, 'ready', {})
    }

    const match = /^\/api\/v1\/threads\/([\w-]{1,100})(?:\/(gate|cancel|messages|patch|spec|delivery|file|review|input|retry-stage|failed-patch))?$/.exec(pathname)
    if (!match) throw new HttpError(404, 'Endpoint not found')
    const [, id, action] = match
    if (method === 'GET' && action === undefined) return json(response, 200, threads.get(id))
    if (method === 'GET' && action === 'spec') return json(response, 200, await threads.spec(id))
    if (action === 'review') {
      if (method === 'GET') {
        const revision = url.searchParams.get('revision')
        const reviewId = url.searchParams.get('reviewId')
        if (revision !== null && !/^[1-9]\d{0,2}$/.test(revision)) throw new HttpError(400, 'Invalid artifact revision')
        return json(response, 200, await threads.getReview(id, { reviewId, revision: revision === null ? undefined : Number(revision) }))
      }
      if (method === 'PUT') {
        const result = threads.editReview(id, await readBody(request, 384 * 1024))
        store.recordAudit(threads.get(id).factoryId ?? 'default', 'review.edited', 'Operator saved an artifact revision',
          { threadId: id, reviewId: result.id, revision: result.revision })
        return json(response, 200, result)
      }
      if (method === 'POST') {
        const result = threads.requestReviewChanges(id, await readBody(request))
        store.recordAudit(result.factoryId ?? 'default', 'review.changes_requested', 'Operator requested changes at an approval gate',
          { threadId: id, reviewId: result.review?.id, revision: result.review?.revision })
        return json(response, 202, result)
      }
    }
    if (method === 'GET' && action === 'file') {
      const path = url.searchParams.get('path')
      const text = await threads.deliverable(id, path)
      const filename = basename(path).replace(/[^a-zA-Z0-9._-]/g, '_')
      response.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': 'attachment; filename="' + filename + '"',
      })
      return response.end(text)
    }
    if (method === 'GET' && (action === 'patch' || action === 'failed-patch')) {
      const failed = action === 'failed-patch'
      const patch = failed ? await threads.failedPatch(id, url.searchParams.get('attempt'), url.searchParams.get('branch')) : await threads.patch(id)
      response.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': 'attachment; filename="' + id + (failed ? '-failed-attempt' : '') + '.patch"',
        'Content-Length': patch.byteLength,
      })
      return response.end(patch)
    }
    if (method === 'POST' && action === 'delivery') return json(response, 200, threads.retryDelivery(id))
    if (method === 'POST' && action === 'gate') {
      const body = await readBody(request)
      const result = threads.gate(id, body)
      store.recordAudit(result.factoryId ?? 'default', 'gate.' + body.decision,
        body.decision === 'approve' ? 'Operator approved a gate' : 'Operator rejected a gate',
        { threadId: id, gateId: body.gateId })
      return json(response, 200, result)
    }
    if (method === 'POST' && action === 'cancel') return json(response, 200, threads.cancel(id))
    if (method === 'POST' && (action === 'input' || action === 'retry-stage')) {
      const body = await readBody(request, action === 'input' ? 384 * 1024 : undefined)
      const result = action === 'input' ? threads.respondToInput(id, body) : threads.retryStage(id, body)
      store.recordAudit(result.factoryId ?? 'default', action === 'input' ? 'input.received' : 'stage.retry_queued',
        action === 'input' ? 'Operator supplied stage input' : 'Operator queued a stage retry', { threadId: id, stageId: result.stageId })
      return json(response, 202, result)
    }
    if (method === 'POST' && action === 'messages') return json(response, 200, await threads.message(id, await readBody(request)))
    throw new HttpError(405, 'Method not allowed')
  }

  const server = createServer({
    requestTimeout: 20_000,
    headersTimeout: 10_000,
    connectionsCheckingInterval: 5_000,
  }, (request, response) => {
    handle(request, response).catch((error) => {
      if (response.headersSent || response.destroyed) {
        response.destroy()
        return
      }
      if (!request.complete) {
        response.setHeader('Connection', 'close')
        request.resume()
      }
      if (error instanceof HttpError || error instanceof ProviderCredentialError || error instanceof EvaluationError || error instanceof ArtifactReviewError) {
        json(response, error.status, { error: error.message })
      } else {
        console.error('Request failed:', error)
        json(response, 500, { error: 'The factory could not complete this request' })
      }
    })
  })

  let closing
  function close() {
    closing ??= (async () => {
      clearInterval(heartbeat)
      const stoppingScheduler = scheduler.close()
      threads.changes.off('change', broadcast)
      const stopped = new Promise((done) => server.close(done))
      for (const response of streams.keys()) response.end()
      const deadline = setTimeout(() => server.closeAllConnections(), 3_000)
      deadline.unref()
      try {
        await stopped
        await stoppingScheduler
        await evaluations.close()
        await threads.close()
      } finally {
        clearTimeout(deadline)
        store.close()
      }
    })()
    return closing
  }

  try {
    await new Promise((done, fail) => {
      server.once('error', fail)
      server.listen(config.port, config.host, () => {
        server.off('error', fail)
        done()
      })
    })
  } catch (error) {
    await close()
    throw error
  }
  scheduler.tick()
  return { server, close }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const app = await startServer()
    const { address, port, family } = app.server.address()
    console.log('ProcessRig listening at http://' + (family === 'IPv6' ? '[' + address + ']' : address) + ':' + port)
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, async () => {
        try {
          await app.close()
        } catch (error) {
          console.error('Shutdown failed:', error.message)
          process.exitCode = 1
        }
      })
    }
  } catch (error) {
    console.error('ProcessRig could not start:', error.message)
    process.exitCode = 1
  }
}
