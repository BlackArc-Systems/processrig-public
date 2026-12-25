import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'

const safePrefix = /^[\w.-]+(?:\/[\w.-]+)*$/
const toolName = /^[A-Za-z0-9_-]{1,80}$/

export function readHookDirectories(env) {
  const directories = JSON.parse(env.BSF_OFS_HOOK_DIRS || '[]')
  if (!Array.isArray(directories) || directories.length > 24 || directories.some((path) =>
    typeof path !== 'string' || !isAbsolute(path) || path !== resolve(path))) {
    throw new Error('BSF_OFS_HOOK_DIRS must be a JSON array of canonical absolute hook directories')
  }
  return new Set(directories)
}

export class HookDenied extends Error {
  constructor(message, stop = false) {
    super(message)
    this.stop = stop
  }
}

async function readHostPolicy(directory) {
  const path = join(directory, 'policy.json')
  if (await realpath(path) !== path) throw new Error('Hook policies must use regular files without symlinks')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > 65_536) throw new Error('Hook policies must be files up to 64 KiB')
    return await file.readFile('utf8')
  } finally { await file.close() }
}

function parseRules(text) {
  const data = JSON.parse(text)
  if (!data || data.version !== 1 || !Array.isArray(data.preToolUse) || data.preToolUse.length > 80 ||
      Object.keys(data).some((key) => !['version', 'preToolUse'].includes(key))) throw new Error('Invalid ProcessRig hook policy')
  return data.preToolUse.map((rule) => {
    if (!rule || typeof rule !== 'object' || !['deny', 'ask', 'allow'].includes(rule.effect) ||
        !toolName.test(rule.tool ?? '') || Object.keys(rule).some((key) => !['tool', 'pathPrefix', 'effect'].includes(key)) ||
        (rule.pathPrefix !== undefined && (typeof rule.pathPrefix !== 'string' || !safePrefix.test(rule.pathPrefix) ||
          rule.pathPrefix.split('/').some((segment) => ['.', '..'].includes(segment))))) {
      throw new Error('Invalid preToolUse hook rule')
    }
    return rule
  })
}

export async function loadHookPolicies(sources, readRepository, diagnostic) {
  const policies = []
  for (const source of sources ?? []) {
    try {
      const text = source.repositoryKey ? await readRepository(source.repositoryKey, source.path + '/policy.json')
        : await readHostPolicy(source.path)
      policies.push({ rules: parseRules(text), onAsk: source.onAsk ?? 'deny' })
    } catch (error) {
      if (source.strict) throw new Error('Could not load a strict ProcessRig hook policy', { cause: error })
      diagnostic('A non-strict ProcessRig hook policy could not be loaded')
    }
  }
  return policies
}

export function checkHookPolicies(policies, tool, path) {
  let denied = false
  let stop = false
  for (const { rules, onAsk } of policies ?? []) {
    for (const rule of rules) {
      if (rule.tool !== tool || (rule.pathPrefix &&
          !(path === rule.pathPrefix || (typeof path === 'string' && path.startsWith(rule.pathPrefix + '/'))))) continue
      denied ||= rule.effect === 'deny' || rule.effect === 'ask'
      stop ||= rule.effect === 'ask' && onAsk === 'fail_run'
    }
  }
  if (denied) throw new HookDenied(stop ? 'A hook required approval and ended the run' : 'A ProcessRig hook denied this tool call', stop)
}
