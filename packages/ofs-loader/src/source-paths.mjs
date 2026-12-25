const localId = '[a-zA-Z0-9_-]+'
const name = '[a-zA-Z0-9_.-](?:[a-zA-Z0-9_. -]*[a-zA-Z0-9_.-])?'
const component = `(?:${localId}|@${localId}/${name})`
const markdown = `(?:${localId}/)*${localId}\\.md`
const workerFile = `(?:worker\\.md|skills/${markdown}|tools/[a-z_]+\\.md)`
const paths = new RegExp(
  `^(?:factory\\.yaml|imports/${localId}\\.ya?ml|workers/${component}/${workerFile}|(?:skills|stages)/${markdown}|automations/${component}/automation\\.md|scorers/${component}/scorer\\.md|(?:runners|routers)/${component}\\.ya?ml|webhooks/${localId}\\.ya?ml|benchmarks/${localId}/(?:suite\\.yaml|tasks/${localId}\\.yaml))$`,
)

export const factorySourceFolders = new Set(['imports', 'workers', 'skills', 'stages', 'automations', 'runners', 'routers', 'webhooks', 'scorers', 'benchmarks'])

export function isFactorySourcePath(path) {
  return typeof path === 'string' && path.length <= 320 &&
    !path.split('/').some((segment) => segment === '.' || segment === '..') && paths.test(path)
}
