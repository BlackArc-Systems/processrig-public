function getBlueprint(definition, blueprintId) {
  const blueprint = definition.blueprints.find(({ id }) => id === blueprintId);
  if (!blueprint) throw new Error(`Unknown blueprint ${blueprintId}`);
  return blueprint;
}

function getStage(blueprint, id) {
  const stage = blueprint.stages.find((stage) => stage.id === id);
  if (!stage) throw new Error(`Unknown stage ${id}`);
  return stage;
}

function transition(state, edges, scopeId = null, sourceId = null) {
  return { ...state, status: 'routing', stageId: sourceId ?? scopeId, gate: null,
    pending: { type: 'edges', edges, scopeId, sourceId } };
}

function queueGates(state, stage, index = 0) {
  return { ...state, status: 'routing', stageId: stage.id, gate: null, pending: { type: 'gates', index } };
}

export function initialState(definition, blueprintId) {
  const blueprint = getBlueprint(definition, blueprintId);
  const state = { status: 'ready', stageId: blueprint.start, gate: null, history: [], scopes: [] };
  if (typeof blueprint.start === 'string' && getStage(blueprint, blueprint.start).kind !== 'scope') return state;
  return transition(state, blueprint.start);
}

export function applyWorkerResult(definition, blueprintId, state, result) {
  if (state.status !== 'ready') throw new Error('Run is not ready for a worker result');
  const stage = getStage(getBlueprint(definition, blueprintId), state.stageId);
  if (typeof result?.output !== 'string' || !result.output.trim()) {
    throw new Error('Worker result must contain nonempty text');
  }
  const history = [...state.history, { stageId: stage.id, worker: stage.worker, output: result.output, decisions: [] }];
  return queueGates({ ...state, history }, stage);
}

export function applyParallelResult(definition, blueprintId, state, outputs) {
  if (state.status !== 'parallel') throw new Error('Run is not ready for a parallel result');
  const stage = getStage(getBlueprint(definition, blueprintId), state.stageId);
  const history = [...state.history, ...outputs, {
    stageId: stage.id, worker: stage.worker, decisions: [],
    output: outputs.map((item) => item.stageId + ': ' + item.output.slice(0, 1500)).join('\n\n').slice(0, 16000),
  }];
  return queueGates({ ...state, history }, stage);
}

export function applyGateDecision(definition, blueprintId, state, decision) {
  if (state.status !== 'waiting' || !state.gate) throw new Error('Run has no pending gate');
  if (typeof decision.approved !== 'boolean' || typeof decision.response !== 'string') {
    throw new Error('Invalid gate decision');
  }
  const blueprint = getBlueprint(definition, blueprintId);
  const stage = getStage(blueprint, state.stageId);
  const latest = state.history.at(-1);
  if (latest?.stageId !== stage.id) throw new Error('Gate has no recorded stage result');
  const index = state.gateIndex ?? stage.gates.findIndex(({ id }) => id === state.gate.id);
  if (index < 0 || state.gate.id !== stage.gates[index]?.id) throw new Error('Pending gate is out of order');
  const decisions = [...latest.decisions, { gateId: state.gate.id, ...decision }];
  const history = [...state.history.slice(0, -1), { ...latest, decisions }];
  const updated = { ...state, history, gate: null };
  if (!decision.approved) {
    if (stage.rejectTo) return transition(updated, stage.rejectTo, stage.parentId, stage.id);
    if (blueprint.specDriven || typeof stage.to === 'string') return { ...updated, status: 'rejected' };
    return transition(updated, stage.to, stage.parentId, stage.id);
  }
  return queueGates(updated, stage, index + 1);
}

export async function settleState(definition, blueprintId, initial, judge, onScope) {
  const blueprint = getBlueprint(definition, blueprintId);
  let state = initial;
  while (state.status === 'routing') {
    const steps = (state.steps ?? 0) + 1;
    if (steps > 150) throw new Error('Workflow reached its transition limit');
    state = { ...state, steps };
    const { pending } = state;
    if (pending.type === 'gates') {
      const stage = getStage(blueprint, state.stageId);
      for (const [offset, gate] of stage.gates.slice(pending.index).entries()) {
        if (gate.when && await judge({
          type: 'gate', worker: stage.worker, stageId: stage.id, conditions: [gate.when], history: state.history,
        }) === null) continue;
        return { ...state, status: 'waiting', pending: null, gate, gateIndex: pending.index + offset };
      }
      state = transition(state, stage.to, stage.parentId, stage.id);
      continue;
    }
    const { edges, scopeId, sourceId } = pending;
    const scope = scopeId && getStage(blueprint, scopeId);
    let target = edges;
    if (Array.isArray(edges)) {
      const selected = await judge({
        type: 'transition', worker: scope?.worker ?? blueprint.worker,
        stageId: sourceId ?? scopeId, conditions: edges.map(({ when }) => when), history: state.history,
      });
      if (selected === null) throw new Error('No transition condition matched at ' + (sourceId ?? scopeId ?? 'workflow entry'));
      target = edges[selected]?.stage;
      if (!target) throw new Error('The routing worker selected an invalid transition');
    }
    if (target === 'end') {
      if (!scope) return { ...state, status: 'completed', stageId: null, pending: null };
      const frame = state.scopes.at(-1);
      if (frame?.id !== scope.id) throw new Error('Workflow left a scope out of order');
      const output = state.history.slice(frame.offset).map((item) => item.stageId + ': ' + item.output.slice(0, 1500)).join('\n\n').slice(0, 16000);
      onScope?.('scope.completed', scope);
      state = queueGates({
        ...state, scopes: state.scopes.slice(0, -1),
        history: [...state.history, { stageId: scope.id, worker: scope.worker, output, decisions: [] }],
      }, scope);
      continue;
    }
    const stage = getStage(blueprint, target);
    if (stage.parallel) return { ...state, status: 'parallel', stageId: target, pending: null };
    if (stage.kind !== 'scope') return { ...state, status: 'ready', stageId: target, pending: null };
    onScope?.('scope.started', stage);
    state = transition({
      ...state, scopes: [...(state.scopes ?? []), { id: stage.id, offset: state.history.length }],
    }, stage.start, stage.id);
  }
  return state;
}
