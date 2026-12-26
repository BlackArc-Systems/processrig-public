import { isLifecycleOnly } from '../../../../packages/automation/src/lifecycle.mjs'
import { nextSchedule, scheduleSlot } from '../../../../packages/automation/src/index.mjs'
import { mapEvents, pollEventSource } from '../../../../packages/event-sources/src/index.mjs'
import { bindHttpTools } from '../../../../packages/http-tools/src/index.mjs'
import { loadComposioTools } from '../../../../packages/composio/src/index.mjs'
import { HttpError } from './threads.mjs'
import { networkAllows } from '../../../../packages/factory-policy/src/index.mjs'

export function createAutomationScheduler({ config, factories, store, threads, pollMcp, now = Date.now }) {
  const controller = new AbortController()
  const jobs = new Map()
  const attempted = new Map()
  const states = new Map()

  function rules(factoryId) {
    return factories.get(factoryId).definition.automations ?? []
  }
  function find(factoryId, id) {
    const rule = rules(factoryId).find((item) => item.id === id && item.enabled)
    if (!rule) throw new HttpError(404, 'Enabled automation not found')
    return rule
  }

  function run(factoryId, rule, key, event) {
    return threads.create({
      title: (event?.title || rule.name).slice(0, 180), prompt: rule.prompt,
      blueprintId: rule.blueprintId, projectId: rule.projectId,
    }, factoryId, key, event ? { summary: event.prompt, context: event.context, id: event.id, reference: event.reference } : undefined,
    { automation: true, workerOverride: rule.workerOverride })
  }

  async function readEvents(factoryId, rule, signal) {
    const { definition } = factories.get(factoryId)
    const policies = [definition.governance?.networkPolicy]
    if (rule.source) {
      if (!networkAllows(policies, config.eventSources?.get(rule.source)?.url)) throw new Error('The event source is outside the factory network policy')
      return pollEventSource(config.eventSources, rule.source, signal)
    }
    const { kind, tool, arguments: args, selectors } = rule.poll
    let data
    if (kind === 'http') {
      if (!definition.customTools?.includes(tool) || !config.httpTools.get(tool)?.automationSafe ||
          !networkAllows(policies, config.httpTools.get(tool)?.url)) {
        throw new Error('The selected HTTP tool is not approved for scheduled use')
      }
      const [binding] = bindHttpTools(config.httpTools, [tool])
      data = await binding.execute(args, signal)
    } else if (kind === 'composio') {
      const binding = definition.composio?.find(({ slug }) => slug === tool)
      if (!binding || !config.composio || !networkAllows(policies, 'https://backend.composio.dev')) throw new Error('The selected Composio tool is unavailable')
      const [connection] = await loadComposioTools(config.composio, [binding], signal)
      data = await connection.execute(args, signal)
    } else {
      data = await pollMcp(definition, tool, args, signal)
    }
    return mapEvents(data, selectors)
  }

  function poll(factoryId, rule) {
    const id = factoryId + '/' + rule.id
    if (jobs.has(id)) return jobs.get(id)
    if (jobs.size >= 6) throw new HttpError(429, 'Too many tool polls are running')
    const task = (async () => {
      const startedAt = new Date(now()).toISOString()
      states.set(id, { status: 'polling', startedAt })
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])
        const events = await readEvents(factoryId, rule, signal)
        signal.throwIfAborted()
        const current = rules(factoryId).find((item) => item.id === rule.id)
        if (current !== rule) throw new Error('The automation configuration changed while polling')
        const created = []
        for (const event of events) {
          const key = JSON.stringify([factoryId, rule.id, 'feed', rule.source ?? rule.poll.tool, event.id])
          if (!store.byAutomation(key)) created.push(run(factoryId, rule, key, event))
        }
        states.set(id, { status: 'ok', startedAt, matched: events.length, created: created.length })
        return { threads: created, matched: events.length, created: created.length }
      } catch (error) {
        states.set(id, { status: 'failed', startedAt, error: error.message })
        throw new HttpError(502, error.message)
      }
    })().finally(() => jobs.delete(id))
    jobs.set(id, task)
    return task
  }

  function tick() {
    if (controller.signal.aborted) return
    const time = now()
    for (const [key, expiry] of attempted) if (time >= expiry) attempted.delete(key)
    for (const { id } of factories.list()) {
      for (const rule of rules(id)) {
        if (!rule.enabled) continue
        for (const schedule of rule.schedules ?? []) {
          const slot = scheduleSlot(schedule, time)
          if (slot === null) continue
          const key = JSON.stringify([id, rule.id, schedule.id, slot])
          try {
            if (rule.source || rule.poll) {
              if (attempted.has(key)) continue
              const task = poll(id, rule)
              attempted.set(key, time + (schedule.everyMinutes ?? 1) * 60000)
              task.catch((error) => console.error('Automation poll failed for ' + id + '/' + rule.id + ': ' + error.message))
            } else if (!store.byAutomation(key)) {
              run(id, rule, key)
            }
          } catch (error) {
            console.error('Could not dispatch automation ' + id + '/' + rule.id + ': ' + error.message)
          }
        }
      }
    }
  }
  const interval = setInterval(tick, 15000)
  interval.unref()

  return {
    tick,
    list: (factoryId) => rules(factoryId).map((rule) => ({
      ...rule, poll: rule.poll && { ...rule.poll, arguments: undefined },
      nextAt: (rule.schedules ?? []).map((schedule) => nextSchedule(schedule, now())).filter(Boolean).sort((a,b) => a-b)[0],
      lastPoll: states.get(factoryId + '/' + rule.id),
    })),
    async run(factoryId, id) {
      const rule = find(factoryId, id)
      if (rule.targetFactory || isLifecycleOnly(rule)) {
        throw new HttpError(400, 'This automation runs when its lifecycle event fires')
      }
      return rule.source || rule.poll ? poll(factoryId, rule)
        : { threads: [run(factoryId, rule)], matched: 1, created: 1 }
    },
    async close() {
      clearInterval(interval)
      controller.abort()
      await Promise.allSettled([...jobs.values()])
    },
  }
}
