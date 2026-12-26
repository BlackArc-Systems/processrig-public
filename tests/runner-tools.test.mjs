import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { normalizeRunnerTools, runnerToolCommand, runnerToolDefinition } from '../packages/sandbox/src/runner-tools.mjs'

test('runner tools pass model input as one argument to the configured executable', () => {
  const [tool] = normalizeRunnerTools({
    script_echo_path: {
      description: 'Echo an argument as data.', argv: ['printf', '%s', '{path}'],
      inputs: { path: 'A file path' },
    },
  })
  const input = 'path with spaces; $HOME and a single quote \x27'
  assert.deepEqual(runnerToolDefinition(tool).function.parameters.required, ['path'])
  assert.equal(execFileSync('/bin/sh', ['-c', runnerToolCommand(tool, { path: input })], { encoding: 'utf8' }), input)
  assert.throws(() => runnerToolCommand(tool, { extra: 'value' }), /exactly the named/)
  assert.throws(() => runnerToolCommand(tool, { path: 'line\nbreak' }), /exactly the named/)
  assert.throws(() => normalizeRunnerTools({
    script_wrong: { description: 'Invalid', argv: ['printf', 'prefix-{path}'], inputs: { path: 'Unused' } },
  }), /complete/)
})
