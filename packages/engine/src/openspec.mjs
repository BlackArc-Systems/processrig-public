import { useWorkspaceTool } from '../../sandbox/src/index.mjs'

export function changeDirectory(id) {
  return 'openspec/changes/' + id.replace(/^thr_/, 'change-')
}

export function demoSpec(thread) {
  const base = changeDirectory(thread.id)
  return [
    ['proposal.md', '## Why\n\n' + thread.prompt + '\n\n## What Changes\n\n- Review the proposed change with a supervisor.'],
    ['design.md', '## Approach\n\nInspect the existing workflow, agree on behavior, and verify the affected paths.'],
    ['tasks.md', '## 1. Implementation\n\n- [ ] Inspect the existing behavior\n- [ ] Implement once approved\n- [ ] Verify acceptance criteria'],
    ['specs/request/spec.md', '## ADDED Requirements\n\n### Requirement: Requested behavior\nThe implementation SHALL satisfy the approved request.\n\n#### Scenario: Acceptance review\n- **WHEN** the change is verified\n- **THEN** the handoff records the observed results'],
  ].map(([path, text]) => ({ path: base + '/' + path, text }))
}

export async function readSpec(repo, id) {
  const dir = changeDirectory(id)
  const read = (path) => useWorkspaceTool(repo, 'read_file', { path }, false)
  const list = async (path) => JSON.parse(await useWorkspaceTool(repo, 'list_files', { path }, false))
  try {
    const capabilities = (await list(dir + '/specs')).filter(({ type }) => type === 'directory')
    if (capabilities.length < 1 || capabilities.length > 12) throw new Error('expected 1 to 12 capability specs')
    const paths = ['proposal.md', 'design.md', 'tasks.md', ...capabilities.map(({ name }) => 'specs/' + name + '/spec.md')]
    const documents = await Promise.all(paths.map(async (name) => {
      const path = dir + '/' + name
      const text = await read(path)
      if (!text.trim() || text.length > 24_000) throw new Error(name + ' must contain 1 to 24,000 characters')
      if (name === 'tasks.md' && !/^\s*- \[[ xX]\]/m.test(text)) throw new Error('tasks.md needs a task checklist')
      if (name.endsWith('/spec.md') && !/^## (ADDED|MODIFIED|REMOVED|RENAMED) Requirements\s*$/m.test(text)) {
        throw new Error(name + ' needs an OpenSpec requirement delta')
      }
      return { path, text }
    }))
    return documents
  } catch (error) {
    throw new Error('The OpenSpec package is incomplete: ' + (error.code || error.message), { cause: error })
  }
}
