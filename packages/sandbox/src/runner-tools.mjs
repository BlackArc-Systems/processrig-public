const identifier = /^[a-z][a-z0-9_]{0,39}$/
const toolName = /^script_[a-z][a-z_]{0,39}$/
const placeholder = /^\{([a-z][a-z0-9_]{0,39})\}$/
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)

export function normalizeRunnerTools(value = {}) {
  if (!object(value) || Object.keys(value).length > 20) throw new Error('runnerTools must define up to 20 named scripts')
  return Object.entries(value).map(([name, entry]) => {
    if (!toolName.test(name) || !object(entry) || Object.keys(entry).some((key) => !['description', 'argv', 'inputs'].includes(key)) ||
        typeof entry.description !== 'string' || !entry.description.trim() || entry.description.length > 1000 ||
        !Array.isArray(entry.argv) || !entry.argv.length || entry.argv.length > 24 ||
        entry.argv.some((arg) => typeof arg !== 'string' || !arg.length || arg.length > 1000 || /[\x00-\x1f]/.test(arg)) ||
        !/^(?:\/[a-zA-Z0-9_.\/-]+|[a-zA-Z0-9_.-]+)$/.test(entry.argv[0])) {
      throw new Error('Invalid runner tool: ' + name + '. Use a script_ name and fixed argv.')
    }
    const inputs = entry.inputs ?? {}
    if (!object(inputs) || Object.keys(inputs).length > 8 || Object.entries(inputs).some(([key, description]) =>
      !identifier.test(key) || typeof description !== 'string' || !description.trim() || description.length > 500)) {
      throw new Error('Runner tool ' + name + ' needs named string input descriptions')
    }
    const used = new Set(entry.argv.slice(1).map((arg) => placeholder.exec(arg)?.[1]).filter(Boolean))
    if (used.size !== Object.keys(inputs).length || [...used].some((key) => !Object.hasOwn(inputs, key))) {
      throw new Error('Runner tool ' + name + ' must use each input as a complete {name} argument')
    }
    return { name, description: entry.description, argv: entry.argv, inputs }
  })
}

export function runnerToolDefinition({ name, description, inputs }) {
  return { type: 'function', function: { name, description, parameters: {
    type: 'object', additionalProperties: false, required: Object.keys(inputs),
    properties: Object.fromEntries(Object.entries(inputs).map(([key, detail]) => [key, { type: 'string', description: detail }])),
  } } }
}

export function runnerToolCommand({ argv, inputs }, args) {
  if (!object(args) || Object.keys(args).length !== Object.keys(inputs).length ||
      Object.keys(inputs).some((key) => !Object.hasOwn(args, key) || typeof args[key] !== 'string' ||
        args[key].length > 2000 || /[\x00-\x1f]/.test(args[key]))) {
    throw new Error('Provide exactly the named runner tool inputs')
  }
  return argv.map((value) => {
    const key = placeholder.exec(value)?.[1]
    const argument = key ? args[key] : value
    return "'" + argument.replaceAll("'", "'\"'\"'") + "'"
  }).join(' ')
}
