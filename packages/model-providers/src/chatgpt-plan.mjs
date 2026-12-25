const endpoint = 'https://api.openai.com/v1'
const namespace = 'blackarc'
const planTurn = Symbol.for('blackarc.chatgptPlanTurn')
const supportedItems = new Set(['message', 'function_call', 'reasoning'])

function isIdentifier(value, maxLength) {
  return typeof value === 'string' && value.length <= maxLength && /^[^\s\x00-\x1f\x7f]+$/.test(value)
}

async function request(profile, path, signal, fetchImpl, body) {
  const token = profile.apiKey
  if (typeof token !== 'string' || token.length > 8_192 || !/^[\x21-\x7e]+$/.test(token)) {
    throw new Error('A provisioned Sign in with ChatGPT access token is required')
  }
  const timeout = AbortSignal.timeout(body ? 120_000 : 20_000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  const payload = body && JSON.stringify(body)
  if (payload && Buffer.byteLength(payload) > 2 * 1024 * 1024) throw new Error('Model request exceeded its size limit')
  let response
  try {
    response = await fetchImpl(endpoint + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: body ? 'text/event-stream' : 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: payload,
      signal: deadline,
      redirect: 'error',
    })
  } catch {
    deadline.throwIfAborted()
    throw new Error('Could not connect to ChatGPT plan inference')
  }
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 401) throw new Error('ChatGPT plan credentials need renewal through the original Sign in with ChatGPT registration')
    if (response.status === 403) throw new Error('The ChatGPT account did not authorize this plan request')
    throw new Error('ChatGPT plan API returned HTTP ' + response.status)
  }
  return response
}

export async function discoverChatgptPlan(profile, signal, fetchImpl = fetch) {
  const response = await request(profile, '/models', signal, fetchImpl)
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body ?? []) {
    bytes += chunk.byteLength
    if (bytes > 2 * 1024 * 1024) throw new Error('ChatGPT plan catalog exceeded its size limit')
    chunks.push(chunk)
  }
  let catalog
  try {
    catalog = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('ChatGPT plan API returned an invalid catalog')
  }
  if (!Array.isArray(catalog?.models)) throw new Error('ChatGPT plan API returned an unsupported catalog')
  const models = new Set()
  for (const { slug, visibility } of catalog.models.filter((entry) => entry && typeof entry === 'object')) {
    if (visibility === 'list' && isIdentifier(slug, 240) && !slug.includes(profile.apiKey)) models.add(slug)
    if (models.size >= 500) break
  }
  return [...models]
}

function callInput({ id, function: tool }) {
  return { type: 'function_call', call_id: id, name: tool.name, namespace, arguments: tool.arguments }
}

function conversation(profile, model, messages) {
  const input = []
  const instructions = []
  const pending = new Map()
  for (const message of messages) {
    if (message.role === 'system' || message.role === 'developer') {
      if (message.content) instructions.push(message.content)
    } else if (message.role === 'tool') {
      const previous = pending.get(message.tool_call_id)
      if (!previous) throw new Error('Model history contains an unmatched tool result')
      pending.delete(message.tool_call_id)
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call_id,
        name: previous.name,
        ...(previous.namespace ? { namespace: previous.namespace } : {}),
        output: message.content ?? '',
      })
    } else if (message.role === 'assistant' || message.role === 'user') {
      const previous = message[planTurn]
      let parts
      if (previous?.provider === profile.id && previous?.model === model) {
        parts = previous.items
      } else {
        parts = [
          ...(message.content ? [{ role: message.role, content: message.content }] : []),
          ...(message.tool_calls ?? []).map(callInput),
        ]
      }
      for (const item of parts) if (item.type === 'function_call') pending.set(item.call_id, item)
      input.push(...parts)
    } else {
      throw new Error('Model history contains an unsupported message role')
    }
  }
  if (pending.size) throw new Error('Model history contains an unfinished tool call')
  return { input, ...(instructions.length ? { instructions: instructions.join('\n\n') } : {}) }
}

async function completedResponse(response) {
  if (!(response.headers.get('content-type') ?? '').toLowerCase().startsWith('text/event-stream') || !response.body) {
    await response.body?.cancel()
    throw new Error('ChatGPT plan API did not return a response stream')
  }
  const decoder = new TextDecoder()
  let bytes = 0
  let buffer = ''
  let fields = []
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > 2 * 1024 * 1024) throw new Error('ChatGPT plan response stream exceeded its size limit')
    buffer += decoder.decode(chunk, { stream: true })
    for (let nextLine = buffer.search(/[\r\n]/); nextLine !== -1; nextLine = buffer.search(/[\r\n]/)) {
      const terminator = buffer[nextLine]
      if (terminator === '\r' && nextLine === buffer.length - 1) break
      const line = buffer.slice(0, nextLine)
      buffer = buffer.slice(nextLine + (terminator === '\r' && buffer[nextLine + 1] === '\n' ? 2 : 1))
      if (line.startsWith('data:')) {
        fields.push(line.slice(5).replace(/^ /, ''))
        continue
      }
      if (line || !fields.length) continue
      const data = fields.join('\n')
      fields = []
      if (data === '[DONE]') throw new Error('ChatGPT plan response stream ended before completion')
      let event
      try {
        event = JSON.parse(data)
      } catch {
        throw new Error('ChatGPT plan API returned an invalid response event')
      }
      if (event?.type === 'response.completed') return event.response
      if (event?.type === 'response.incomplete') {
        throw new Error(event.response?.incomplete_details?.reason === 'max_output_tokens'
          ? 'Model output reached its token limit' : 'Model response was incomplete')
      }
      if (['error', 'response.failed', 'response.cancelled'].includes(event?.type)) {
        throw new Error('ChatGPT plan inference did not complete')
      }
    }
  }
  throw new Error('ChatGPT plan response stream ended before completion')
}

function normalizedOutput(result, profile, model, tools) {
  if (result?.status && result.status !== 'completed') throw new Error('Model did not complete its response')
  if (!Array.isArray(result?.output)) throw new Error('Model did not return output')
  const items = result.output.filter((item) => supportedItems.has(item?.type))
  const parts = items.flatMap((item) => item.type === 'message' && Array.isArray(item.content) ? item.content : [])
  if (parts.some((part) => part?.type === 'refusal')) throw new Error('Model declined to complete the request')
  const content = parts.filter((part) => part?.type === 'output_text' && typeof part.text === 'string')
    .map(({ text }) => text).join('\n')
  const names = new Set(tools.map((tool) => tool.function.name))
  const ids = new Set()
  const toolCalls = items.filter((item) => item.type === 'function_call').map((item) => {
    const { call_id: id, name, arguments: args } = item
    if (!isIdentifier(id, 64) || ids.has(id) || !names.has(name) ||
        (item.namespace && item.namespace !== namespace) || typeof args !== 'string' ||
        (item.status && item.status !== 'completed')) {
      throw new Error('Model returned an invalid tool call')
    }
    ids.add(id)
    return { id, type: 'function', function: { name, arguments: args } }
  })
  const message = { content: content || null }
  if (toolCalls.length) {
    message.tool_calls = toolCalls
    message[planTurn] = {
      provider: profile.id, model,
      items: items.filter((item) => item.type !== 'reasoning' || typeof item.encrypted_content === 'string'),
    }
  }
  const usage = result.usage && { prompt_tokens: result.usage.input_tokens, completion_tokens: result.usage.output_tokens }
  return { message, usage }
}

export async function chatgptPlan({ profile, model, messages, tools = [], signal, fetchImpl = fetch }) {
  const definitions = tools.map(({ function: tool }) => ({
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters ?? { type: 'object', properties: {} },
    strict: false,
  }))
  const response = await request(profile, '/responses', signal, fetchImpl, {
    model, ...conversation(profile, model, messages),
    store: false,
    stream: true,
    include: ['reasoning.encrypted_content'],
    ...(definitions.length ? { tools: [{
      type: 'namespace', name: namespace, description: 'Tools provided by the BlackArc workspace.', tools: definitions,
    }] } : {}),
  })
  return normalizedOutput(await completedResponse(response), profile, model, tools)
}
