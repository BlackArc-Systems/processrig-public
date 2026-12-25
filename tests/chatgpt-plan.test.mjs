import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatgptPlan, discoverChatgptPlan } from '../packages/model-providers/src/chatgpt-plan.mjs'

const profile = { id: 'chatgpt-personal', apiKey: 'provisioned-fixture-token', baseUrl: 'https://ignored.example/v1' }
const messages = [{ role: 'system', content: 'Use BlackArc tools.' }, { role: 'user', content: 'Read the file.' }]
const tools = [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }]
const model = 'fixture-model'

function eventStream(events) {
  const body = new TextEncoder().encode(events.map((event) => 'event: ' + event.type + '\r\ndata: ' +
    JSON.stringify(event) + '\r\n\r\n').join(''))
  return new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < body.length; i += 11) controller.enqueue(body.slice(i, i + 11))
      controller.close()
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } })
}

test('ChatGPT plan uses public stateless SSE and replays a completed namespaced tool turn', async () => {
  const completed = (output) => ({
    type: 'response.completed',
    response: { status: 'completed', output, usage: { input_tokens: 3, output_tokens: 4 } },
  })
  const reasoning = { type: 'reasoning', id: 'rs_fixture', summary: [], encrypted_content: 'opaque-fixture-data' }
  const call = {
    type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name: 'read_file', namespace: 'blackarc',
    arguments: '{"path":"sample.txt"}', status: 'completed',
  }
  const common = { profile, model, tools }
  const result = await chatgptPlan({ ...common, messages, fetchImpl: async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/responses')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers.Authorization, 'Bearer ' + profile.apiKey)
    assert.equal(init.headers.Accept, 'text/event-stream')
    const body = JSON.parse(init.body)
    assert.deepEqual(body, {
      model, input: [messages[1]], instructions: messages[0].content, store: false, stream: true,
      include: ['reasoning.encrypted_content'], tools: [{
        type: 'namespace', name: 'blackarc', description: 'Tools provided by the BlackArc workspace.', tools: [{
          type: 'function', name: 'read_file', parameters: { type: 'object' }, strict: false,
        }],
      }],
    })
    return eventStream([{ type: 'response.created' }, completed([reasoning, call])])
  } })
  assert.deepEqual(result.message.tool_calls, [{
    id: 'call_fixture', type: 'function', function: { name: 'read_file', arguments: '{"path":"sample.txt"}' },
  }])
  assert.deepEqual(result.usage, { prompt_tokens: 3, completion_tokens: 4 })
  assert.doesNotMatch(JSON.stringify(result.message), /opaque-fixture-data/)
  const next = await chatgptPlan({ ...common, messages: [
    ...messages, { role: 'assistant', ...result.message }, { role: 'tool', tool_call_id: 'call_fixture', content: 'fixture output' },
  ], fetchImpl: async (_url, { body }) => {
    assert.deepEqual(JSON.parse(body).input, [
      messages[1], reasoning, call,
      { type: 'function_call_output', call_id: 'call_fixture', name: 'read_file', namespace: 'blackarc', output: 'fixture output' },
    ])
    return eventStream([completed([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Read successfully.' }] }])])
  } })
  assert.deepEqual(next.message, { content: 'Read successfully.' })
})

test('ChatGPT plan catalog keeps visible slugs and expired credentials return a renewal error', async () => {
  const catalog = await discoverChatgptPlan(profile, undefined, async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/models')
    assert.equal(init.method, 'GET')
    assert.equal(init.headers.Authorization, 'Bearer ' + profile.apiKey)
    return Response.json({ models: [
      { slug: 'first', visibility: 'list' },
      { slug: 'private', visibility: 'hidden' },
      { slug: 'first', visibility: 'list' },
      { slug: profile.apiKey, visibility: 'list' },
      { slug: 'second', visibility: 'list' },
    ] })
  })
  assert.deepEqual(catalog, ['first', 'second'])
  await assert.rejects(discoverChatgptPlan(profile, undefined, async () =>
    Response.json({ error: profile.apiKey }, { status: 401 })), /need renewal/)
})

test('ChatGPT plan fails on incomplete streams without returning partial text', async () => {
  await assert.rejects(chatgptPlan({ profile, model, messages, fetchImpl: async () =>
    eventStream([{ type: 'response.output_text.delta', delta: 'partial' }]) }), /ended before completion/)
  await assert.rejects(chatgptPlan({ profile, model, messages, fetchImpl: async () =>
    eventStream([{ type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } }]) }),
  /token limit/)
})
