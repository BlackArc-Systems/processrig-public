export const anthropicTurn = Symbol.for('blackarc.anthropicTurn')

function argumentObject(json) {
  try {
    const value = JSON.parse(json)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    // Keep untrusted tool input out of the error message.
  }
  throw new Error('Model history contains invalid tool arguments')
}

function conversation(messages, model, base, provider) {
  const system = []
  const turns = []
  for (const message of messages) {
    const { role, content, tool_calls: calls, tool_call_id: callId } = message
    if (role === 'system' || role === 'developer') {
      if (typeof content === 'string' && content) system.push(content)
      continue
    }
    const text = typeof content === 'string' && content ? [{ type: 'text', text: content }] : []
    const outputRole = role === 'assistant' ? 'assistant' : 'user'
    let blocks
    if (role === 'assistant') {
      const native = message[anthropicTurn]
      blocks = native?.model === model && native.base === base && native.provider === provider
        ? native.content
        : [...text, ...(calls ?? []).map((call) => ({
          type: 'tool_use', id: call.id, name: call.function.name, input: argumentObject(call.function.arguments),
        }))]
    } else if (role === 'tool') {
      blocks = [{ type: 'tool_result', tool_use_id: callId, content: content ?? '' }]
    } else if (role === 'user') {
      blocks = text
    } else {
      throw new Error('Model history contains an unsupported message role')
    }
    if (!blocks.length) continue
    const previous = turns.at(-1)
    if (previous?.role === outputRole) previous.content.push(...blocks)
    else turns.push({ role: outputRole, content: [...blocks] })
  }
  return { system: system.join('\n\n'), turns }
}

export async function anthropic({ profile, model, messages, tools, signal, send }) {
  const base = String(profile.baseUrl).replace(/\/+$/, '')
  const provider = profile.id ?? 'anthropic'
  const { system, turns } = conversation(messages, model, base, provider)
  const response = await send({
    provider,
    url: base + '/messages',
    headers: {
      'anthropic-version': '2023-06-01',
      ...(profile.apiKey ? { 'x-api-key': profile.apiKey } : {}),
    },
    body: {
      model,
      max_tokens: profile.maxOutputTokens ?? 4096,
      messages: turns,
      ...(system ? { system } : {}),
      ...(tools?.length ? { tools: tools.map(({ function: tool }) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters ?? { type: 'object', properties: {} },
      })) } : {}),
    },
    signal,
  })
  const reason = response?.stop_reason
  if (reason === 'max_tokens') throw new Error('Model output reached its token limit')
  if (reason === 'model_context_window_exceeded') throw new Error('Model reached its context window limit')
  if (reason === 'refusal') throw new Error('Model declined to complete the request')
  if (reason && !['end_turn', 'stop_sequence', 'tool_use'].includes(reason)) {
    throw new Error('Model did not finish its response')
  }
  if (!Array.isArray(response?.content)) throw new Error('Model did not return a message')

  const text = response.content.filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text).join('')
  const seen = new Set()
  const calls = response.content.filter((part) => part?.type === 'tool_use').map(({ id, name, input }) => {
    if (typeof id !== 'string' || !id || seen.has(id) || typeof name !== 'string' || !name ||
        !input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Model returned an invalid tool call')
    }
    seen.add(id)
    return { id, type: 'function', function: { name, arguments: JSON.stringify(input) } }
  })
  if (reason === 'tool_use' && !calls.length) throw new Error('Model returned an invalid tool call')
  const usage = response.usage && {
    prompt_tokens: Number.isSafeInteger(response.usage.input_tokens)
      ? response.usage.input_tokens + (response.usage.cache_creation_input_tokens ?? 0) +
        (response.usage.cache_read_input_tokens ?? 0)
      : undefined,
    completion_tokens: response.usage.output_tokens,
  }
  const message = { content: text || null }
  if (calls.length) {
    message.tool_calls = calls
    if (response.content.some((part) => part?.type === 'thinking' || part?.type === 'redacted_thinking')) {
      message[anthropicTurn] = { model, base, provider, content: response.content }
    }
  }
  return { message, usage }
}
