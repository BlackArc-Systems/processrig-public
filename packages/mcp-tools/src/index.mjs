import { createHash } from 'node:crypto'
import Ajv from 'ajv'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

const profileId = /^[a-z][a-z0-9_-]{0,62}$/
const toolName = /^[A-Za-z0-9_.:-]{1,128}$/
const envKey = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const secretField = /^(?:authorization|cookie|set-cookie|(?:access|refresh|bearer|id)[_-]?token|(?:client|api)[_-]?secret|api[_-]?key|password|credentials?)$/i
const validator = new Ajv({ strict: false, ownProperties: true, validateFormats: false, addUsedSchema: false })
const maxResponseBytes = 384 * 1024

function isRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function toolNames(value) {
  if (!Array.isArray(value) || value.length > 32 ||
      value.some((name) => typeof name !== 'string' || !toolName.test(name)) ||
      new Set(value).size !== value.length) {
    throw new Error('MCP profile requires up to 32 unique exact tool names')
  }
  return [...value]
}

export function normalizeMcpBindings(bindings = {}) {
  if (!isRecord(bindings) || Object.keys(bindings).length > 8) throw new Error('MCP bindings must be an object containing up to 8 profiles')
  return Object.fromEntries(Object.entries(bindings).map(([id, names]) => {
    if (!profileId.test(id)) throw new Error('Invalid MCP profile name')
    return [id, toolNames(names)]
  }))
}

export function readMcpConfig(env) {
  let raw
  try {
    raw = JSON.parse(env.BSF_MCP_SERVERS || '{}')
  } catch {
    throw new Error('BSF_MCP_SERVERS must be a JSON object of MCP profiles')
  }
  if (!isRecord(raw) || Object.keys(raw).length > 24) throw new Error('BSF_MCP_SERVERS requires up to 24 named MCP profiles')
  const profiles = new Map()
  for (const [id, record] of Object.entries(raw)) {
    if (!profileId.test(id) || !isRecord(record) ||
        Object.keys(record).some((key) => !['url', 'tokenEnv', 'tools', 'allowWrites'].includes(key))) {
      throw new Error('Invalid MCP server profile')
    }
    let url
    try {
      if (typeof record.url !== 'string' || record.url.length > 2_000) throw new TypeError()
      url = new URL(record.url)
    } catch {
      throw new Error('MCP profiles require a valid absolute URL')
    }
    if (url.username || url.password || url.hash || url.search ||
        !['http:', 'https:'].includes(url.protocol) ||
        (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
      throw new Error('MCP URLs require HTTPS or loopback HTTP with credentials provided separately')
    }
    let token = ''
    if (record.tokenEnv !== undefined) {
      if (typeof record.tokenEnv !== 'string' || !envKey.test(record.tokenEnv) || typeof env[record.tokenEnv] !== 'string' ||
          !env[record.tokenEnv].trim() || /[^\x21-\x7e]/.test(env[record.tokenEnv])) {
        throw new Error('An MCP profile references an invalid or missing server credential')
      }
      token = env[record.tokenEnv]
    }
    const tools = new Set(toolNames(record.tools))
    const allowWrites = new Set(toolNames(record.allowWrites ?? []))
    if ([...allowWrites].some((name) => !tools.has(name))) throw new Error('MCP write permissions must be a subset of the profile tool list')
    profiles.set(id, { id, url, token, tools, allowWrites })
  }
  return profiles
}

function transportFetch(profile, scope, fetchImpl) {
  return async (input, init) => {
    const request = new Request(input, { ...init, redirect: 'error' })
    if (request.url !== profile.url.href || !['GET', 'POST', 'DELETE'].includes(request.method)) {
      throw new Error('MCP request was outside its configured endpoint')
    }
    const deadline = AbortSignal.any([request.signal, scope, AbortSignal.timeout(request.method === 'DELETE' ? 4_000 : 20_000)])
    const response = await fetchImpl(request, { redirect: 'error', signal: deadline })
    if (!response.body) return response
    let bytes = 0
    const limited = response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        bytes += chunk.byteLength
        if (bytes > maxResponseBytes) throw new Error('MCP response exceeded its size limit')
        controller.enqueue(chunk)
      },
    }))
    return new Response(limited, { status: response.status, statusText: response.statusText, headers: response.headers })
  }
}

function publicName(id, name) {
  const visible = ('mcp_' + id + '_' + name.replace(/[^a-zA-Z0-9_-]/g, '_')).slice(0, 47)
  const suffix = createHash('sha256').update(id + '\0' + name).digest('hex').slice(0, 16)
  return visible + '_' + suffix
}

function redactedText(value, token) {
  if (token) value = value.replaceAll(token, '[redacted]')
  return value.replace(/\bBearer +[^\s"'<>]+/gi, 'Bearer [redacted]')
}

function redactedJSON(value, token) {
  return JSON.stringify(value, (key, child) => {
    if (secretField.test(key)) return '[redacted]'
    return typeof child === 'string' ? redactedText(child, token) : child
  })
}

function exposeTool(profile, tool, client, stageSignal) {
  const readOnly = tool.annotations?.readOnlyHint === true && tool.annotations?.destructiveHint !== true
  if (!profile.allowWrites.has(tool.name) && !readOnly) {
    throw new Error('An MCP tool is missing read-only annotations or explicit host permission')
  }
  const schema = tool.inputSchema
  const serialized = JSON.stringify(schema)
  if (!isRecord(schema) || schema.type !== 'object' || Buffer.byteLength(serialized) > 24 * 1024 ||
      (profile.token && serialized.includes(JSON.stringify(profile.token).slice(1, -1)))) {
    throw new Error('MCP returned an unsupported input schema')
  }
  let valid
  try {
    valid = validator.compile(schema)
    if (valid.$async) throw new Error()
  } catch {
    throw new Error('MCP returned an invalid input schema')
  }
  return {
    provider: profile.id,
    toolName: tool.name,
    readOnly,
    definition: {
      type: 'function',
      function: {
        name: publicName(profile.id, tool.name),
        description: redactedText((tool.description ?? tool.name).slice(0, 1_000), profile.token),
        parameters: schema,
      },
    },
    async execute(args, signal = stageSignal) {
      if (!isRecord(args) || Buffer.byteLength(JSON.stringify(args)) > 24 * 1024 || !valid(args)) {
        throw new Error('Arguments did not match the MCP tool schema')
      }
      const deadline = AbortSignal.any([signal, stageSignal, AbortSignal.timeout(20_000)])
      let result
      try {
        result = await client.callTool({ name: tool.name, arguments: args }, { timeout: 20_000, signal: deadline })
      } catch {
        deadline.throwIfAborted()
        throw new Error('The configured MCP tool could not complete the request')
      }
      if (result.isError) throw new Error('The MCP tool reported an unsuccessful execution')
      const output = result.structuredContent === undefined
        ? (result.content ?? []).filter(({ type }) => type === 'text').map(({ text }) => redactedText(text, profile.token)).join('\n')
        : redactedJSON(result.structuredContent, profile.token)
      if (Buffer.byteLength(output) > 32 * 1024) throw new Error('MCP tool output exceeded the model context limit')
      return output
    },
  }
}

export async function loadMcpTools(config, bindings = {}, signal, fetchImpl = fetch) {
  const scope = new AbortController()
  const deadline = signal ? AbortSignal.any([signal, scope.signal]) : scope.signal
  const connections = []
  let closed
  function close() {
    closed ??= (async () => {
      await Promise.allSettled(connections.map(async ({ client, transport }) => {
        try { await transport.terminateSession() } finally { await client.close() }
      }))
      scope.abort()
    })()
    return closed
  }
  const allowed = Object.entries(normalizeMcpBindings(bindings)).filter(([, names]) => names.length)
    .map(([id, names]) => {
      const profile = config?.get(id)
      if (!profile || names.some((name) => !profile.tools.has(name))) {
        throw new Error('MCP bindings must select explicitly allowed tools from configured profiles')
      }
      return { profile, names }
    })
  try {
    const groups = await Promise.all(allowed.map(async ({ profile, names }) => {
      const client = new Client({ name: 'processrig', version: '0.3.0' }, {
        versionNegotiation: { mode: 'auto' },
        listMaxPages: 4,
      })
      const transport = new StreamableHTTPClientTransport(profile.url, {
        requestInit: {
          redirect: 'error',
          headers: profile.token ? { Authorization: 'Bearer ' + profile.token } : {},
        },
        fetch: transportFetch(profile, deadline, fetchImpl),
      })
      connections.push({ client, transport })
      let listed
      try {
        await client.connect(transport, { timeout: 12_000, signal: deadline })
        listed = await client.listTools(undefined, { timeout: 12_000, signal: deadline })
      } catch {
        deadline.throwIfAborted()
        throw new Error('Could not discover tools for MCP profile ' + profile.id)
      }
      return names.map((name) => {
        const tool = listed.tools.find((candidate) => candidate.name === name)
        if (!tool) throw new Error('A bound MCP tool was not found in profile ' + profile.id)
        return exposeTool(profile, tool, client, deadline)
      })
    }))
    return { tools: groups.flat(), close }
  } catch (error) {
    scope.abort()
    await close()
    throw error
  }
}
