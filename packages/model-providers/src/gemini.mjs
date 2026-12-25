import { randomUUID } from 'node:crypto'

// Native history holds opaque continuation data. A symbol keeps it out of JSON serialization.
export const geminiTurn = Symbol.for('blackarc.geminiTurn')

const isObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const filteredReasons = new Set([
  'SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY',
  'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION', 'ESCALATION', 'PUP_LIMITED_DISABLED',
])

function argumentObject(json) {
  try {
    const value = JSON.parse(json)
    if (isObject(value)) return value
  } catch {
    // Keep untrusted tool input out of the error message.
  }
  throw new Error('Model history contains invalid tool arguments')
}

function conversation(messages, model, base, provider) {
  const contents = []
  const instructions = []
  const pending = new Map()
  for (const message of messages) {
    const { role, content } = message
    const text = typeof content === 'string' && content ? [{ text: content }] : []
    if (role === 'system' || role === 'developer') {
      instructions.push(...text)
      continue
    }
    let parts
    if (role === 'assistant') {
      const calls = message.tool_calls ?? []
      const native = message[geminiTurn]
      if (native?.model === model && native.base === base && native.provider === provider) {
        parts = native.parts
        const functions = parts.filter((part) => part.functionCall)
        for (const [index, call] of calls.entries()) pending.set(call.id, functions[index].functionCall)
      } else {
        parts = [...text, ...calls.map(({ id, function: call }) => {
          const functionCall = { name: call.name, args: argumentObject(call.arguments), id }
          pending.set(id, functionCall)
          return { functionCall }
        })]
      }
    } else if (role === 'tool') {
      const call = pending.get(message.tool_call_id)
      if (!call) throw new Error('Model history contains an unmatched tool result')
      pending.delete(message.tool_call_id)
      parts = [{ functionResponse: {
        name: call.name,
        ...(call.id ? { id: call.id } : {}),
        response: { output: content ?? '' },
      } }]
    } else if (role === 'user') {
      parts = text
    } else {
      throw new Error('Model history contains an unsupported message role')
    }
    if (!parts.length) continue
    const outputRole = role === 'assistant' ? 'model' : 'user'
    const previous = contents.at(-1)
    if (previous?.role === outputRole) previous.parts.push(...parts)
    else contents.push({ role: outputRole, parts: [...parts] })
  }
  return { instructions, contents }
}

export async function gemini({ profile, model, messages, tools, signal, send }) {
  const base = String(profile.baseUrl).replace(/\/+$/, '')
  const provider = profile.id ?? 'gemini'
  const modelId = model.replace(/^models\//, '')
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(modelId)) throw new Error('Invalid Gemini model ID')
  const { instructions, contents } = conversation(messages, modelId, base, provider)
  const response = await send({
    provider,
    url: base + '/models/' + modelId + ':generateContent',
    headers: profile.apiKey ? { 'x-goog-api-key': profile.apiKey } : {},
    body: {
      contents,
      generationConfig: { maxOutputTokens: profile.maxOutputTokens ?? 4096 },
      ...(instructions.length ? { systemInstruction: { parts: instructions } } : {}),
      ...(tools?.length ? { tools: [{ functionDeclarations: tools.map(({ function: tool }) => ({
        name: tool.name,
        description: tool.description,
        parametersJsonSchema: tool.parameters ?? { type: 'object', properties: {} },
      })) }] } : {}),
    },
    signal,
  })
  const candidate = response?.candidates?.[0]
  const reason = candidate?.finishReason
  if (reason === 'MAX_TOKENS' || reason === 'CONTINUATION') throw new Error('Model output reached its token limit')
  if (filteredReasons.has(reason) || (response?.promptFeedback?.blockReason &&
      response.promptFeedback.blockReason !== 'BLOCK_REASON_UNSPECIFIED')) {
    throw new Error('Model declined to complete the request')
  }
  if (reason === 'MALFORMED_FUNCTION_CALL') throw new Error('Model returned an invalid tool call')
  if (reason && reason !== 'STOP') throw new Error('Model did not finish its response')
  if (!Array.isArray(candidate?.content?.parts)) throw new Error('Model did not return a message')

  const parts = candidate.content.parts
  const text = parts.filter((part) => !part?.thought && typeof part?.text === 'string').map((part) => part.text).join('')
  const seen = new Set()
  const calls = parts.filter((part) => part?.functionCall).map(({ functionCall: call }) => {
    const { name, args = {}, id = 'call_' + randomUUID() } = call
    if (typeof id !== 'string' || !id || seen.has(id) || typeof name !== 'string' || !name || !isObject(args)) {
      throw new Error('Model returned an invalid tool call')
    }
    seen.add(id)
    return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
  })
  const message = { content: text || null }
  if (calls.length) {
    message.tool_calls = calls
    message[geminiTurn] = { model: modelId, base, provider, parts }
  }
  const reported = response.usageMetadata
  const count = (first, second) => Number.isSafeInteger(first) || Number.isSafeInteger(second)
    ? (Number.isSafeInteger(first) ? first : 0) + (Number.isSafeInteger(second) ? second : 0)
    : undefined
  const usage = reported && {
    prompt_tokens: count(reported.promptTokenCount, reported.toolUsePromptTokenCount),
    completion_tokens: count(reported.candidatesTokenCount, reported.thoughtsTokenCount),
  }
  return { message, usage }
}
