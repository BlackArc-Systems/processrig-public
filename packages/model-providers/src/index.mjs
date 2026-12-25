import { chat, responses } from './openai.mjs'
import { anthropic } from './anthropic.mjs'
import { gemini } from './gemini.mjs'
import { chatgptPlan, discoverChatgptPlan } from './chatgpt-plan.mjs'

const adapters = { openai: chat, 'openai-responses': responses, 'chatgpt-plan': chatgptPlan, anthropic, gemini }

async function send({ url, headers, body, signal, provider, limit = 512 * 1024 }) {
  const payload = body && JSON.stringify(body)
  if (payload && Buffer.byteLength(payload) > 2 * 1024 * 1024) throw new Error('Model request exceeded its size limit')
  let response
  try {
    response = await fetch(url, {
      method: body ? 'POST' : 'GET', signal, redirect: 'error',
      headers: { Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }), ...headers },
      body: payload,
    })
  } catch {
    signal.throwIfAborted()
    throw new Error('Could not connect to model provider ' + provider)
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Model provider ' + provider + ' returned HTTP ' + response.status)
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > limit) throw new Error('Model provider response exceeded its size limit')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks)) }
  catch { throw new Error('Model provider returned an invalid JSON response') }
}

export async function requestModel({ profile, model }, messages, tools, signal) {
  if (!profile.configured) throw new Error('Set the credentials for model provider ' + profile.id)
  return adapters[profile.type]({ profile, model, messages, tools, signal, send })
}

export async function discoverModels(profile, signal) {
  if (!profile.configured) throw new Error('Set the credentials for model provider ' + profile.id)
  if (profile.type === 'chatgpt-plan') return discoverChatgptPlan(profile, signal)
  const headers = {}
  if (profile.type === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01'
    if (profile.apiKey) headers['x-api-key'] = profile.apiKey
  } else if (profile.type === 'gemini') {
    if (profile.apiKey) headers['x-goog-api-key'] = profile.apiKey
  } else if (profile.apiKey) headers.Authorization = 'Bearer ' + profile.apiKey

  const results = new Set(profile.models)
  let cursor
  for (let page = 0; page < 5 && results.size < 500; page += 1) {
    const url = new URL(profile.baseUrl + '/models')
    if (profile.type === 'anthropic') {
      url.searchParams.set('limit', '100')
      if (cursor) url.searchParams.set('after_id', cursor)
    } else if (profile.type === 'gemini') {
      url.searchParams.set('pageSize', '100')
      if (cursor) url.searchParams.set('pageToken', cursor)
    }
    const data = await send({ url, headers, signal, provider: profile.id, limit: 4 * 1024 * 1024 })
    const models = profile.type === 'gemini' ? data.models : data.data
    if (!Array.isArray(models)) throw new Error('Model provider returned an unsupported catalog')
    for (const model of models) {
      const id = profile.type === 'gemini' ? model.name?.replace(/^models\//, '') : model.id
      if (profile.type === 'gemini' && !model.supportedGenerationMethods?.includes('generateContent')) continue
      if (typeof id === 'string' && id.length <= 240 && /^[^\s\x00-\x1f]+$/.test(id) &&
          (!profile.apiKey || !id.includes(profile.apiKey))) results.add(id)
    }
    const next = profile.type === 'gemini' ? data.nextPageToken : profile.type === 'anthropic' && data.has_more ? data.last_id : null
    if (typeof next !== 'string' || !next || next === cursor || next.length > 1000) break
    cursor = next
  }
  return [...results].slice(0, 500).sort((a,b) => a.localeCompare(b))
}
