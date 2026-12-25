import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'

const imagePattern = /^[a-zA-Z0-9][a-zA-Z0-9/_.:@-]{0,254}$/
export const componentName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/
const digest = (value) => createHash('sha256').update(value).digest()
const headerPattern = /^[!#$%&'*+.^_`|~0-9a-z-]+$/
const credentialName = /auth|cookie|secret|token|password|signature|api[-_]?key|credentials?/i
const eventPath = /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+){0,7}$/

export function readRunnerImages(env) {
  const images = JSON.parse(env.BSF_RUNNER_IMAGES || '[]')
  if (!Array.isArray(images) || images.length > 32 || images.some((image) => typeof image !== 'string' || !imagePattern.test(image))) {
    throw new Error('BSF_RUNNER_IMAGES must be a JSON array of up to 32 Docker image names')
  }
  return new Set(images)
}

export function readWebhookSecrets(env) {
  const bindings = JSON.parse(env.BSF_WEBHOOK_SECRETS || '{}')
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings) || Object.keys(bindings).length > 64) {
    throw new Error('BSF_WEBHOOK_SECRETS must map secret names to host environment variables')
  }
  return new Map(Object.entries(bindings).map(([name, key]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_-]{0,127}$/.test(name) || !/^[A-Z_][A-Z0-9_]{0,127}$/.test(key) ||
        !/^[\x21-\x7e]{24,4096}$/.test(env[key] ?? '')) throw new Error('An invalid or missing webhook secret is configured')
    return [name, env[key]]
  }))
}

export function normalizeRunner(id, data) {
  if (data.extends) throw new Error('Runner ' + id + ': shared runner requires a resolver')
  const platform = { os: 'linux', ...data.platform }
  const setupCommands = (data.setupCommands ?? []).filter((command) => command?.trim())
  const image = platform.linux?.dockerImage
  if ((image !== undefined && !imagePattern.test(image)) || setupCommands.length > 20 ||
      setupCommands.some((command) => command.length > 4_000)) throw new Error('Runner ' + id + ': invalid image or setup commands')
  return { id, description: data.description ?? '', platform, instanceShape: data.instanceShape,
    setupCommands, capabilities: data.capabilities }
}

export function runnerUnavailable(runner, config) {
  if (runner.platform.os !== 'linux' || runner.capabilities?.computerUse || runner.platform.linux?.registryCredentialSecretName) {
    return 'This runner requires an unavailable platform, registry credential, or computer-use capability.'
  }
  if ((runner.instanceShape?.vcpus ?? 0) > 16 || (runner.instanceShape?.memoryGb ?? 0) > 32) {
    return 'This runner exceeds the local verification size limit.'
  }
  if (!config.runnerImages?.has(runner.platform.linux.dockerImage) && config.runnerImage !== runner.platform.linux.dockerImage) {
    return 'The operator must approve its image in BSF_RUNNER_IMAGES before this runner can be used.'
  }
  return null
}

export function normalizeWebhook(id, data) {
  const deliveryIdHeader = data.deliveryIdHeader?.toLowerCase()
  if (deliveryIdHeader && (!headerPattern.test(deliveryIdHeader) || credentialName.test(deliveryIdHeader))) {
    throw new Error('Webhook ' + id + ': delivery ID must use a non-credential HTTP header')
  }
  const contextPath = data['x-blackarc']?.contextPath
  if (contextPath !== undefined && (!eventPath.test(contextPath) || credentialName.test(contextPath))) {
    throw new Error('Webhook ' + id + ': contextPath must select a non-credential payload field')
  }
  return { id, authMode: data.authMode ?? 'token', signatureScheme: data.signatureScheme,
    secretName: data.secretName, deliveryIdHeader, enabled: data.enabled !== false, contextPath }
}

export function supportsWebhook(webhook) {
  return webhook.authMode !== 'signature' || ['github', 'hmac-sha256'].includes(webhook.signatureScheme)
}

export function authenticateWebhook(webhook, headers, query, raw, secret) {
  let supplied
  let expected = secret
  if (webhook.authMode === 'signature') {
    supplied = headers['x-hub-signature-256']
    expected = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex')
  } else if (webhook.authMode === 'url-token') {
    supplied = !headers.authorization && query.getAll('token').length === 1 ? query.get('token') : null
  } else {
    supplied = /^Bearer ([^\s]+)$/i.exec(headers.authorization ?? '')?.[1]
  }
  return typeof supplied === 'string' && supplied.length <= 4_096 && timingSafeEqual(digest(supplied), digest(expected))
}

function fieldAt(payload, path) {
  return path.split('.').reduce((current, key) =>
    current && typeof current === 'object' && Object.hasOwn(current, key) ? current[key] : undefined, payload)
}

export function matchWebhook(automation, id, payload) {
  return automation.webhookTriggers?.some((trigger) => trigger.source === id &&
    Object.entries(trigger.fields).every(([key, value]) => fieldAt(payload, key) === value))
}

export function webhookContext(webhook, payload, secrets) {
  const raw = webhook.contextPath && fieldAt(payload, webhook.contextPath)
  if (typeof raw !== 'string') return ''
  let context = raw.slice(0, 3_000)
  for (const secret of secrets) context = context.replaceAll(secret, '[REDACTED]')
  return context
}

function normalizedHost(value) {
  const host = value.toLowerCase().replace(/\.$/, '')
  if (!isIP(host) && !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host)) throw new Error('Network policy requires literal hostnames or IP addresses')
  return host
}

export function normalizeNetwork(policy) {
  if (policy == null) return null
  return {
    allowedHosts: policy.allowedHosts?.map(normalizedHost) ?? (policy.deniedHosts?.length ? null : []),
    deniedHosts: (policy.deniedHosts ?? []).map(normalizedHost),
  }
}

export function networkAllows(policies, url) {
  if (!policies?.some(Boolean)) return true
  if (!url) return false
  const host = normalizedHost(new URL(url).hostname.replace(/^\[|\]$/g, ''))
  return policies.every((policy) => !policy ||
    (!policy.deniedHosts.includes(host) && (policy.allowedHosts === null || policy.allowedHosts.includes(host))))
}

function approvedMcpEntry(entry, profile) {
  if (!profile || !entry.url || Object.keys(entry.headers ?? {}).length) return false
  try { return new URL(entry.url).href === profile.url.href }
  catch { return false }
}

export function effectiveMcpBindings(definition, worker, profiles) {
  if (worker.mcpServers === undefined) return definition.mcp ?? {}
  return Object.fromEntries(Object.entries(worker.mcpServers).flatMap(([id, entry]) => {
    const profile = profiles?.get(id)
    return approvedMcpEntry(entry, profile) ? [[id, definition.mcp?.[id] ?? [...profile.tools]]] : []
  }))
}

export function runtimeDenial(definition, worker, config) {
  if (worker.hooks?.some(({ format }) => format !== 'processrig')) return 'This worker declares hook sources with an unsupported runtime format.'
  if (worker.hooks?.some(({ path, repository }) => !repository && !config.hookDirectories?.has(path))) {
    return 'Register the host hook directory before running this worker.'
  }
  if (worker.secretNames?.length) return 'Worker secret injection is unavailable. Use operator-managed connection credentials.'
  if (worker.harness?.type && worker.harness.type !== 'processrig') return 'This worker requests an external harness. Choose a ProcessRig model profile.'
  if (worker.harness?.auth || worker.harness?.reasoningLevel) return 'This worker requests unsupported harness authentication or reasoning settings.'
  if (worker.mcpServers && Object.entries(worker.mcpServers).some(([id, entry]) =>
    !approvedMcpEntry(entry, config.mcp?.get(id)))) return 'This worker requests an unapproved MCP transport or endpoint.'
  if (worker.runner) {
    const runner = definition.runners?.find(({ id }) => id === worker.runner)
    if (!runner) return 'The worker’s named runner is unavailable.'
    return runnerUnavailable(runner, config)
  }
  return null
}
