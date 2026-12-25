const declaration = /^[ \t]*<(slot|choice)\b([^>\r\n]*?)(?:\/>(?=[ \t]*$)|>([\s\S]*?)<\/\1>(?=[ \t]*$))/gm
const attribute = /\b([\w-]+)=(?:"([^"\r\n]*)"|'([^'\r\n]*)')/g

function record(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

export function sharedWorkerValidationShape(data) {
  if (!record(data?.params)) return data
  const params = Object.fromEntries(Object.entries(data.params).map(([name, value]) => [name,
    record(value) && Object.keys(value).length === 1 && value.text === '' ? { text: 'empty-slot' } : value,
  ]))
  return { ...data, params }
}

// The OFS text also permits import-qualified worker replacement keys.
// Only the schema view uses plain keys. The resolver sees the original aliases.
export function sharedFactoryValidationShape(manifest) {
  function scope(data, depth = 0) {
    if (!record(data)) return data
    if (depth > 16) throw new Error('Invalid shared blueprint graph or unsupported nesting depth')
    const shape = { ...data }
    if (record(data.stages)) {
      shape.stages = Object.fromEntries(Object.entries(data.stages).map(([name, stage]) => [name, scope(stage, depth + 1)]))
    }
    if (record(data.workers)) {
      const workers = new Map(Object.entries(data.workers))
      let next = 0
      for (const [key, value] of Object.entries(data.workers)) {
        const [alias, name, extra] = key.split('/')
        if (extra !== undefined || !name || name.length > 120 || name.trim() !== name || ['.', '..'].includes(name) ||
            !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}$/.test(alias) || ['warp', 'team'].includes(alias.toLowerCase()) ||
            /[@\\:*?\[\]\x00-\x1f\x7f-\x9f]/.test(name)) continue
        let marker
        do { marker = 'replacement-' + next++ } while (workers.has(marker))
        workers.delete(key)
        workers.set(marker, value)
      }
      shape.workers = Object.fromEntries(workers)
    }
    return shape
  }
  if (!record(manifest) || !Object.hasOwn(manifest, 'blueprint')) return manifest
  return { ...manifest, blueprint: scope(manifest.blueprint) }
}

function attrs(text) {
  return Object.fromEntries([...text.matchAll(attribute)].map((match) => [match[1], match[2] ?? match[3]]))
}

export function renderSharedPrompt(source, values = {}, overrideBody = '') {
  if (typeof source !== 'string' || source.length > 120_000 || !values || typeof values !== 'object' || Array.isArray(values)) {
    throw new Error('Invalid shared prompt or prompt parameters')
  }
  const inputs = { ...values, ...(overrideBody ? { additional_instructions: { text: overrideBody } } : {}) }
  const names = new Set()
  let fenced = null
  let prose = ''
  let result = ''
  function flush() {
    result += prose.replace(declaration, (tag, type, attributes, body) => {
      const { name, default: fallback } = attrs(attributes)
      if (!name || !/^[a-zA-Z_][a-zA-Z0-9_-]{0,80}$/.test(name) || names.has(name)) throw new Error('Invalid or duplicate prompt parameter')
      names.add(name)
      const input = Object.hasOwn(inputs, name) ? inputs[name] : undefined
      const supplied = typeof input === 'string' ? input : input?.text
      if (input !== undefined && typeof supplied !== 'string') throw new Error('Invalid prompt parameter: ' + name)
      if (type === 'slot') {
        const defaultText = body?.match(/<default>([\s\S]*?)<\/default>/)?.[1].trim()
        return supplied ?? defaultText ?? ''
      }
      const choices = new Map()
      for (const [, raw, text] of (body ?? '').matchAll(/<when\b([^>\r\n]*)>([\s\S]*?)<\/when>/g)) {
        const { value } = attrs(raw)
        if (typeof value !== 'string' || !value || choices.has(value)) throw new Error('Invalid choice in prompt parameter: ' + name)
        choices.set(value, text.trim())
      }
      if (!choices.has(supplied ?? fallback)) throw new Error('Unknown choice for prompt parameter: ' + name)
      return choices.get(supplied ?? fallback)
    })
    prose = ''
  }

  for (const line of source.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const mark = /^ {0,3}(```+|~~~+)/.exec(line)?.[1]
    if (mark) {
      if (!fenced) {
        flush()
        fenced = mark
      } else if (mark[0] === fenced[0] && mark.length >= fenced.length && line.trim() === mark) fenced = null
      result += line
    } else if (fenced) result += line
    else prose += line
  }
  flush()
  for (const name of Object.keys(inputs)) {
    if (!names.has(name)) throw new Error('Unknown prompt parameter: ' + name)
  }
  return result.trim()
}
