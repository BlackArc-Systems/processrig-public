export const lifecycleEvents = {
  'thread.created': 'Run queued',
  'thread.message': 'Follow-up submitted',
  'stage.entered': 'Stage starting',
  'stage.completed': 'Stage completed',
  'stage.failed': 'Stage failed',
  'scope.started': 'Nested scope starting',
  'scope.completed': 'Nested scope completed',
  'parallel.started': 'Parallel scope starting',
  'branch.completed': 'Parallel branch completed',
  'parallel.completed': 'Parallel scope joined',
  'gate.opened': 'Approval requested',
  'gate.approved': 'Gate approved',
  'gate.rejected': 'Gate rejected',
  'review.changes_requested': 'Changes requested',
  'review.edited': 'Operator revision saved',
  'review.revised': 'Worker revision saved',
  'review.failed': 'Revision failed',
  'model.started': 'Before model request',
  'model.finished': 'After model request',
  'tool.started': 'Before tool call',
  'tool.finished': 'After tool call',
  'child.started': 'Delegate started',
  'child.completed': 'Delegate completed',
  'child.failed': 'Delegate failed',
  'thread.completed': 'Run completed',
  'thread.canceled': 'Run canceled',
  'thread.interrupted': 'Run interrupted',
  'delivery.completed': 'Pull request published',
  'delivery.failed': 'Pull request delivery failed',
}

export const joinEvents = ['thread.created', 'stage.completed', 'parallel.completed', 'gate.approved', 'gate.rejected']
export const outputEvents = ['stage.completed', 'parallel.completed', 'thread.completed']

export const isLifecycleOnly = (rule) => Boolean(rule.hooks?.length && !rule.schedules?.length &&
  !rule.webhookTriggers?.length && !rule.poll && !rule.source)
const filterNames = ['blueprint', 'stage', 'worker', 'tool', 'gate', 'ok']

export function normalizeLifecycleHooks(triggers, extension, file) {
  const hooks = triggers.filter(({ provider }) => provider === 'processrig').map(({ event, filter = {} }) => {
    if (!Object.hasOwn(lifecycleEvents, event) || Object.entries(filter).some(([key, value]) =>
      !filterNames.includes(key) || (key === 'ok' ? typeof value !== 'boolean'
        : typeof value !== 'string' || !value.trim() || value.length > 150))) {
      throw new Error(file + ': unknown lifecycle event or invalid hook filter')
    }
    return { event, filter }
  })
  const { targetFactory, waitForCompletion = false, includeOutput = false } = extension
  if (targetFactory !== undefined && (typeof targetFactory !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(targetFactory))) {
    throw new Error(file + ': invalid target factory ID')
  }
  if (hooks.length > 12 || typeof waitForCompletion !== 'boolean' || typeof includeOutput !== 'boolean' ||
      (waitForCompletion && (!hooks.length || hooks.some(({ event }) => !joinEvents.includes(event)))) ||
      (includeOutput && (!hooks.length || hooks.some(({ event }) => !outputEvents.includes(event))))) {
    throw new Error(file + ': invalid hook options for the selected events')
  }
  return { hooks, targetFactory, waitForCompletion, includeOutput }
}
