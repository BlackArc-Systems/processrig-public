import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const outputLimit = 128 * 1024
const snapshotLimit = 32 * 1024 * 1024

export async function archiveWorkspace(repo, signal) {
  try {
    const { stdout } = await execute('tar', ['-cf', '-', '--exclude=.git', '-C', repo, '.'], {
      encoding: 'buffer', timeout: 25_000, maxBuffer: snapshotLimit, signal,
    })
    return stdout
  } catch {
    signal.throwIfAborted()
    throw new Error('Could not create a verification snapshot within the 32 MiB limit')
  }
}

export async function verifyWorkspace(repo, image, command, signal, runner) {
  if (typeof command !== 'string' || !command.trim() || command.length > 4000) {
    throw new Error('Verification command must contain 1 to 4,000 characters')
  }
  const archive = await archiveWorkspace(repo, signal)
  const size = runner?.instanceShape
  const arch = runner?.platform.arch
  const name = 'blackarc-check-' + randomUUID()
  const options = { signal, timeout: 120_000, maxBuffer: outputLimit, killSignal: 'SIGKILL' }
  const args = [
    'run', '--interactive', '--name', name, '--rm', '--pull', 'never', '--network', 'none',
    '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--user', '65534:65534', '--pids-limit', '128', '--memory', size ? size.memoryGb + 'g' : '768m',
    '--cpus', String(size?.vcpus ?? 2),
    ...(arch ? ['--platform', 'linux/' + (arch === 'aarch64' ? 'arm64' : 'amd64')] : []),
    '--tmpfs', '/work:rw,exec,nosuid,nodev,size=384m,mode=1777',
    '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m,mode=1777',
    '--env', 'HOME=/tmp', '--workdir', '/work', '--entrypoint', '/bin/sh',
    image, '-c', 'mkdir /work/snapshot && cd /work/snapshot && tar -xf - --no-same-owner --no-same-permissions && exec /bin/sh -ec "$1\nexec /bin/sh -c \\"\\$1\\"" processrig "$2"',
    'blackarc', runner?.setupCommands.join('\n') ?? '', command,
  ]
  try {
    const operation = execute('docker', args, options)
    operation.child.stdin.on('error', () => {})
    operation.child.stdin.end(archive)
    const { stdout, stderr } = await operation
    return { exitCode: 0, stdout, stderr }
  } catch (error) {
    signal.throwIfAborted()
    if (typeof error.code === 'number' && error.code !== 125) {
      return { exitCode: error.code, stdout: error.stdout, stderr: error.stderr }
    }
    throw new Error('Verification could not finish. Check the runner image, command availability, output limit, and timeout.')
  } finally {
    await execute('docker', ['rm', '-f', name], { timeout: 5000 }).catch(() => {})
  }
}
