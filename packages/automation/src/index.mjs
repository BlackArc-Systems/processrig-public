import { Cron } from 'croner'

export function normalizeSchedules(triggers, extension = {}) {
  const timezone = extension.timezone ?? 'UTC'
  if (typeof timezone !== 'string' || timezone.length > 100) throw new Error('Use an IANA timezone')
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }) }
  catch { throw new Error('Unknown automation timezone') }
  if (extension.everyMinutes !== undefined) return [{ id: 'interval', everyMinutes: extension.everyMinutes }]
  const schedules = (triggers ?? []).filter((trigger) => trigger.provider === 'schedule' && trigger.schedule)
  if (schedules.filter(({ schedule }) => !schedule.name).length > 1) throw new Error('At most one inline schedule may omit its name')
  return schedules.map(({ schedule }, index) => {
    const cron = schedule.cron.trim()
    if (cron.startsWith('@every ')) {
      const duration = cron.slice(7).trim()
      if (!/^(?:[1-9]\d*[dhm])+$/.test(duration)) throw new Error('Interval schedules use whole minutes, hours, or days')
      const sizes = { d: 1440, h: 60, m: 1 }
      const everyMinutes = [...duration.matchAll(/(\d+)([dhm])/g)].reduce((sum, [, amount, unit]) => sum + Number(amount) * sizes[unit], 0)
      if (everyMinutes > 525600) throw new Error('An interval cannot exceed one year')
      return { id: schedule.name || 'cron-' + (index + 1), everyMinutes }
    }
    if (!(cron.startsWith('@') || cron.split(/\s+/).length === 5)) throw new Error('Use a five-field cron expression')
    const error = Cron.validate(cron, { timezone })
    if (!error.valid) throw new Error('Invalid cron schedule: ' + error.message)
    return { id: schedule.name || 'cron-' + (index + 1), cron, timezone }
  })
}

export function scheduleSlot(schedule, now) {
  if (schedule.everyMinutes) return String(Math.floor(now / (schedule.everyMinutes * 60000)))
  const minute = Math.floor(now / 60000) * 60000
  const job = new Cron(schedule.cron, { timezone: schedule.timezone, paused: true })
  try { return job.match(new Date(minute)) ? new Date(minute).toISOString() : null }
  finally { job.stop() }
}

export function nextSchedule(schedule, now) {
  if (schedule.everyMinutes) return new Date((Math.floor(now / (schedule.everyMinutes * 60000)) + 1) * schedule.everyMinutes * 60000)
  const job = new Cron(schedule.cron, { timezone: schedule.timezone, paused: true })
  try { return job.nextRun(new Date(now)) }
  finally { job.stop() }
}

function object(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

export function normalizePoll(extension) {
  const source = extension.eventSource
  if (source !== undefined && (typeof source !== 'string' || !/^[a-z][a-z0-9_-]{0,48}$/.test(source))) {
    throw new Error('Invalid event source ID')
  }
  const poll = extension.poll
  if (poll === undefined) return { source }
  if (source || !object(poll) || !['http', 'mcp', 'composio'].includes(poll.kind) ||
      typeof poll.tool !== 'string' || !/^[A-Za-z0-9_./:-]{1,160}$/.test(poll.tool) ||
      (poll.arguments !== undefined && !object(poll.arguments))) {
    throw new Error('Use either eventSource or a single poll tool binding')
  }
  const selectors = {}
  for (const name of ['itemsPath', 'idPath', 'titlePath', 'promptPath', 'contextPath', 'revisionPath']) {
    const value = poll[name]
    if (value !== undefined && (typeof value !== 'string' || !/^[\w.-]{0,128}$/.test(value))) {
      throw new Error('Invalid event field selector')
    }
    if (value !== undefined) selectors[name] = value
  }
  const args = poll.arguments ?? {}
  if (Buffer.byteLength(JSON.stringify(args)) > 24 * 1024) throw new Error('Polling arguments are too large')
  return { poll: { kind: poll.kind, tool: poll.tool, arguments: args, selectors } }
}
