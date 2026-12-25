import assert from 'node:assert/strict'
import { test } from 'node:test'
import { anthropic, anthropicTurn } from '../packages/model-providers/src/anthropic.mjs'
import { gemini, geminiTurn } from '../packages/model-providers/src/gemini.mjs'

const parameters = { type: 'object', properties: { path: { type: 'string' } }, additionalProperties: false }
const tools = [{ type: 'function', function: { name: 'read_file', description: 'Read a file', parameters } }]
const messages = [
  { role: 'system', content: 'Use the project instructions.' },
  { role: 'user', content: 'Read both files.' },
]
const signal = new AbortController().signal

test('Anthropic Messages replays native thinking blocks and groups tool results', async () => {
  const request = {
    profile: { baseUrl: 'https://claude.example/v1/', apiKey: 'fake', id: 'claude-fixture', maxOutputTokens: 5000 },
    model: 'claude-test', messages, tools, signal,
  }
  const nativeContent = [
    { type: 'redacted_thinking', data: 'opaque-fixture' },
    { type: 'text', text: 'Reading.' },
    { type: 'tool_use', id: 'toolu_a', name: 'read_file', input: { path: 'a.txt' } },
    { type: 'tool_use', id: 'toolu_b', name: 'read_file', input: { path: 'b.txt' } },
  ]
  const result = await anthropic({ ...request, send: async (input) => {
    assert.equal(input.url, 'https://claude.example/v1/messages')
    assert.equal(input.provider, 'claude-fixture')
    assert.equal(input.headers['anthropic-version'], '2023-06-01')
    assert.equal(input.headers['x-api-key'], 'fake')
    assert.equal(input.signal, signal)
    assert.equal(input.body.max_tokens, 5000)
    assert.equal(input.body.system, messages[0].content)
    assert.deepEqual(input.body.messages, [{ role: 'user', content: [{ type: 'text', text: messages[1].content }] }])
    assert.deepEqual(input.body.tools, [{ name: 'read_file', description: 'Read a file', input_schema: parameters }])
    return {
      stop_reason: 'tool_use',
      content: nativeContent,
      usage: { input_tokens: 16, output_tokens: 6, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 },
    }
  } })
  assert.equal(result.message.content, 'Reading.')
  assert.deepEqual(result.message[anthropicTurn].content, nativeContent)
  assert.doesNotMatch(JSON.stringify(result.message), /opaque-fixture/)
  assert.equal(result.message.tool_calls[0].function.arguments, '{"path":"a.txt"}')
  assert.deepEqual(result.usage, { prompt_tokens: 21, completion_tokens: 6 })

  const followup = await anthropic({
    ...request,
    messages: [
      ...messages,
      { role: 'assistant', ...result.message },
      { role: 'tool', tool_call_id: 'toolu_a', content: 'contents A' },
      { role: 'tool', tool_call_id: 'toolu_b', content: 'contents B' },
    ],
    send: async ({ body }) => {
      assert.deepEqual(body.messages.slice(1), [
        { role: 'assistant', content: nativeContent },
        { role: 'user', content: [
          { type: 'tool_result', tool_use_id: 'toolu_a', content: 'contents A' },
          { type: 'tool_result', tool_use_id: 'toolu_b', content: 'contents B' },
        ] },
      ])
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'A and B.' }] }
    },
  })
  assert.deepEqual(followup.message, { content: 'A and B.' })
})

test('Gemini replays signed native parts and groups tool results with matching IDs', async () => {
  const request = {
    profile: { baseUrl: 'https://gemini.example/v1beta', apiKey: 'fake', id: 'gemini-fixture', maxOutputTokens: 6000 },
    model: 'models/gemini-test', messages, tools, signal,
  }
  const nativeParts = [
    { text: 'Private thought summary', thought: true },
    { text: 'Reading.' },
    { functionCall: { id: 'native-a', name: 'read_file', args: { path: 'a.txt' } }, thoughtSignature: 'opaque-fixture' },
    { functionCall: { name: 'read_file', args: { path: 'b.txt' } } },
  ]
  const result = await gemini({ ...request, send: async (input) => {
    assert.equal(input.url, 'https://gemini.example/v1beta/models/gemini-test:generateContent')
    assert.equal(input.provider, 'gemini-fixture')
    assert.equal(input.headers['x-goog-api-key'], 'fake')
    assert.equal(input.signal, signal)
    assert.equal(input.body.generationConfig.maxOutputTokens, 6000)
    assert.deepEqual(input.body.systemInstruction, { parts: [{ text: messages[0].content }] })
    assert.deepEqual(input.body.contents, [{ role: 'user', parts: [{ text: messages[1].content }] }])
    assert.deepEqual(input.body.tools, [{ functionDeclarations: [
      { name: 'read_file', description: 'Read a file', parametersJsonSchema: parameters },
    ] }])
    return {
      candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: nativeParts } }],
      usageMetadata: { promptTokenCount: 12, toolUsePromptTokenCount: 2, candidatesTokenCount: 5, thoughtsTokenCount: 4 },
    }
  } })
  const [a, b] = result.message.tool_calls
  assert.equal(a.id, 'native-a')
  assert.match(b.id, /^call_/)
  assert.equal(result.message.content, 'Reading.')
  assert.doesNotMatch(JSON.stringify(result.message), /opaque-fixture|Private thought/)
  assert.deepEqual(result.usage, { prompt_tokens: 14, completion_tokens: 9 })
  const final = await gemini({
    ...request,
    messages: [
      ...messages,
      { role: 'assistant', content: result.message.content, tool_calls: [a, b], [geminiTurn]: result.message[geminiTurn] },
      { role: 'tool', tool_call_id: a.id, content: 'contents A' },
      { role: 'tool', tool_call_id: b.id, content: 'contents B' },
    ],
    send: async ({ body }) => {
      assert.deepEqual(body.contents.slice(1), [
        { role: 'model', parts: nativeParts },
        { role: 'user', parts: [
          { functionResponse: { id: 'native-a', name: 'read_file', response: { output: 'contents A' } } },
          { functionResponse: { name: 'read_file', response: { output: 'contents B' } } },
        ] },
      ])
      return { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'A and B.' }] } }] }
    },
  })
  assert.deepEqual(final.message, { content: 'A and B.' })
})

test('native providers reject truncated and blocked responses', async () => {
  const request = { profile: { baseUrl: 'http://localhost' }, model: 'fixture', messages, tools, signal }
  await assert.rejects(anthropic({ ...request, send: async () => ({ stop_reason: 'max_tokens' }) }), /token limit/)
  await assert.rejects(anthropic({ ...request, send: async () => ({ stop_reason: 'refusal' }) }), /declined/)
  await assert.rejects(gemini({ ...request, send: async () => ({ candidates: [{ finishReason: 'MAX_TOKENS' }] }) }), /token limit/)
  await assert.rejects(gemini({ ...request, send: async () => ({ promptFeedback: { blockReason: 'SAFETY' } }) }), /declined/)
})
