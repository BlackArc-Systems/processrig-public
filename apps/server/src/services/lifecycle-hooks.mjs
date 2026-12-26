export function matchLifecycleJobs(thread, type, data, count) {
  if (thread.benchmark) return []
  const finalStage = type === 'thread.completed' ? thread.state.history.at(-1) : undefined
  const stage = data?.stageId ?? finalStage?.stageId ?? thread.stageId
  const blueprint = thread.definition.blueprints.find(({ id }) => id === thread.blueprintId)
  const worker = data?.worker ?? finalStage?.worker ?? blueprint?.stages.find(({ id }) => id === stage)?.worker
  const event = {
    event: type, blueprint: thread.blueprintId, stage, worker,
    tool: data?.tool ?? (type === 'tool.finished' ? data?.name : undefined),
    gate: data?.gateId ?? thread.gate?.id, ok: data?.ok,
  }
  const lineage = thread.hookLineage ?? []
  return (thread.definition.automations ?? []).filter((rule) => rule.enabled &&
    rule.hooks?.some((trigger) => trigger.event === type &&
      Object.entries(trigger.filter).every(([key, value]) => event[key] === value)))
    .filter((rule) => !lineage.includes(JSON.stringify([thread.factoryId, rule.id])))
    .map((rule) => {
      const key = JSON.stringify([thread.factoryId, rule.id])
      const fence = lineage.length >= 4
      return { rule, event, lineage: [...lineage, key], fence,
        output: rule.includeOutput ? thread.state.history.findLast(({ stageId }) => !event.stage || event.stage === stageId)?.output?.slice(0, 8_000) : undefined }
    })
    .filter(({ rule, fence }) => rule.waitForCompletion || !fence && count++ < 64)
}
