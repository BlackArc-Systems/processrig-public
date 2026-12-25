import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { loadFactory } from '../../../packages/ofs-loader/src/index.mjs'
import { readSharedRegistrations } from '../../../packages/ofs-loader/src/shared-git.mjs'

const usage = 'Usage: npm run validate -- [factory-directory] [--json]'
const defaultFactory = fileURLToPath(new URL('../../../factories/minimal/', import.meta.url))

async function main() {
  let arguments_
  try {
    arguments_ = parseArgs({
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        json: { type: 'boolean' },
      },
    })
  } catch (error) {
    console.error(error.message + '\n' + usage)
    return 2
  }
  const { positionals: [command, path, ...extra], values } = arguments_
  if (values.help) {
    console.log(usage)
    return 0
  }
  if (command !== 'validate' || extra.length) {
    console.error(usage)
    return 2
  }
  try {
    const factory = await loadFactory(path || process.env.BSF_FACTORY_DIR || defaultFactory, { sharedSources: readSharedRegistrations() })
    if (values.json) {
      console.log(JSON.stringify({
        valid: true,
        name: factory.name,
        version: factory.version,
        digest: factory.digest,
        blueprints: factory.blueprints.map((blueprint) => blueprint.id),
        imports: factory.imports,
      }))
    } else {
      console.log(`${factory.name} is valid (Open Factory Spec ${factory.version}, ${factory.blueprints.length} blueprints).`)
    }
    return 0
  } catch (error) {
    if (values.json) console.log(JSON.stringify({ valid: false, error: error.message }))
    else console.error(error.message)
    return 1
  }
}

process.exitCode = await main()
