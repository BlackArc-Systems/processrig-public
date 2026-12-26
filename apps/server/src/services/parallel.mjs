import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  applyWorkspacePatch, changedPaths, exportPatch, parallelBaseline,
} from '../../../../packages/sandbox/src/index.mjs'

export async function runParallel({ branches, repo, directory, signal, limit, work, retainFailedLayer }) {
  const completed = new Set()
  const outputs = []
  while (completed.size < branches.length) {
    signal.throwIfAborted()
    const layer = branches.filter((stage) => !completed.has(stage.id) && stage.needs.every((id) => completed.has(id)))
    if (!layer.length) throw new Error('Parallel scope has unresolved dependencies')
    const pending = repo ? await exportPatch(repo, signal) : null
    const root = repo ? await mkdtemp(join(directory, 'parallel-')) : null
    try {
      const results = []
      for (let offset = 0; offset < layer.length; offset += limit) {
        const cancel = new AbortController()
        const stageSignal = AbortSignal.any([signal, cancel.signal])
        let primaryError
        const batch = layer.slice(offset, offset + limit)
        const settled = await Promise.allSettled(batch.map(async (stage, index) => {
          try {
            const copy = root ? join(root, String(offset + index)) : undefined
            if (copy) await parallelBaseline(copy, repo, pending, copy + '.patch', stageSignal)
            const output = await work(stage, copy, outputs, stageSignal)
            const patch = copy ? await exportPatch(copy, stageSignal) : null
            const paths = patch?.length ? await changedPaths(copy, stageSignal) : []
            return { stage, output, patch, paths }
          } catch (error) {
            primaryError ??= error
            cancel.abort()
            throw error
          }
        }))
        if (primaryError) throw primaryError
        results.push(...settled.map(({ value }) => value))
      }
      const owners = new Map()
      for (const result of results) {
        for (const path of result.paths) {
          if (owners.has(path)) throw new Error('Parallel branch conflict on ' + path + ' (' + owners.get(path) + ' and ' + result.stage.id + ')')
          owners.set(path, result.stage.id)
        }
      }
      if (root) {
        const combined = Buffer.concat(results.map(({ patch }) => patch))
        if (combined.length > 8 * 1024 * 1024) throw new Error('Parallel patch exceeds 8 MiB')
        await applyWorkspacePatch(repo, combined, join(root, 'combined.patch'), signal)
      }
      for (const { stage, output } of results) {
        outputs.push({ stageId: stage.id, worker: stage.worker, output, decisions: [] })
        completed.add(stage.id)
      }
    } catch (error) {
      if (root) await retainFailedLayer?.(root, layer)
      throw error
    } finally {
      if (root) await rm(root, { recursive: true, force: true })
    }
  }
  return outputs
}
