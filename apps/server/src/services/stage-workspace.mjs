import { constants } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

function copyWorkspace(source, destination) {
  return cp(source, destination, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
}

export async function exists(path) {
  return lstat(path).then(() => true, (error) => {
    if (error.code === 'ENOENT') return false
    throw error
  })
}

export async function checkpointWorkspace(repo, attempt) {
  await mkdir(attempt, { mode: 0o700 })
  try {
    await copyWorkspace(repo, join(attempt, 'checkpoint'))
  } catch (error) {
    await rm(attempt, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

export async function restoreWorkspace(repo, attempt) {
  const partial = join(attempt, 'partial')
  // The archive can already exist if the service stopped during a previous restore.
  const archived = await exists(partial)
  if (archived && await exists(repo)) return
  const scratch = await mkdtemp(join(attempt, 'restore-'))
  try {
    const restored = join(scratch, 'repo')
    await copyWorkspace(join(attempt, 'checkpoint'), restored)
    if (!archived) await rename(repo, partial)
    await rename(restored, repo)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
