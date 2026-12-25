import Ajv from 'ajv'

const keyPattern = /^[a-z][a-z0-9_]{0,47}$/
const maximumResponse = 64 * 1024

export function normalizeHttpToolIds(ids = []) {
  if (!Array.isArray(ids) || ids.length > 16 || new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== 'string' || !keyPattern.test(id))) {
    throw new Error('customTools must list up to 16 unique HTTP tool IDs')
  }
  return ids
}

export function readHttpTools(env) {
  const raw = JSON.parse(env.BSF_HTTP_TOOLS || '{}')
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('BSF_HTTP_TOOLS must be a JSON object')
  const ajv = new Ajv({ strict: false, validateFormats: false })
  const tools = new Map()
  for (const id of normalizeHttpToolIds(Object.keys(raw))) {
    const { url: address, description, parameters, tokenEnv, automationSafe } = raw[id] ?? {}
    const url = new URL(address)
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) ||
      url.username || url.password || url.hash || url.search) {
      throw new Error('HTTP tool ' + id + ' requires a fixed HTTPS or loopback HTTP endpoint')
    }
    if (typeof description !== 'string' || !description.trim() || description.length > 1000 ||
        !parameters || parameters.type !== 'object' || typeof parameters.properties !== 'object') {
      throw new Error('HTTP tool ' + id + ' needs a description and an object parameters schema')
    }
    if (tokenEnv !== undefined && (typeof tokenEnv !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(tokenEnv) || !env[tokenEnv])) {
      throw new Error('Set the token environment variable for HTTP tool ' + id)
    }
    tools.set(id, { url, description, parameters, automationSafe: automationSafe === true, token: tokenEnv ? env[tokenEnv] : null, valid: ajv.compile(parameters) })
  }
  return tools
}

export function bindHttpTools(registry, ids = []) {
  return ids.map((id) => {
    const tool = registry?.get(id)
    if (!tool) throw new Error('HTTP tool is not registered: ' + id)
    return {
      definition: { type: 'function', function: { name: 'http_' + id, description: tool.description, parameters: tool.parameters } },
      async execute(args, signal) {
        if (!tool.valid(args) || Buffer.byteLength(JSON.stringify(args)) > 24 * 1024) {
          throw new Error('The HTTP tool arguments do not match its configured schema')
        }
        const response = await fetch(tool.url, {
          method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
          headers: { 'Content-Type': 'application/json', ...(tool.token && { Authorization: 'Bearer ' + tool.token }) },
          body: JSON.stringify(args),
        })
        if (!response.ok) {
          await response.body?.cancel()
          throw new Error('The HTTP tool returned status ' + response.status)
        }
        const chunks = []
        let size = 0
        for await (const chunk of response.body) {
          size += chunk.byteLength
          if (size > maximumResponse) throw new Error('The HTTP tool exceeded its response limit')
          chunks.push(chunk)
        }
        const text = JSON.stringify(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        return tool.token ? text.replaceAll(tool.token, '[redacted]') : text
      },
    }
  })
}
