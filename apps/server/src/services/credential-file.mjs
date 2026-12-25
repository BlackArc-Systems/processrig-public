import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { link, mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

const maxVaultLength = 256 * 1024
const algorithm = 'aes-256-gcm'

async function readPrivate(path, limit) {
  let handle
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error('Could not open the provider credential vault file')
  }
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > limit || (info.mode & 0o077)) {
      throw new Error('Provider credential vault files must use owner-only permissions and valid sizes')
    }
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

async function writePrivate(dataDir, data, publish) {
  const temporaryDir = await mkdtemp(join(dataDir, '.provider-vault-'))
  try {
    const path = join(temporaryDir, 'entry')
    const handle = await open(path, 'wx', 0o600)
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await publish(path)
  } finally {
    await rm(temporaryDir, { recursive: true, force: true })
  }
}

async function masterKey(dataDir, keyPath, vaultExists) {
  const stored = await readPrivate(keyPath, 32)
  if (stored?.length === 32) return stored
  if (stored || vaultExists) throw new Error('The provider credential vault master key is missing or invalid')
  const key = randomBytes(32)
  try {
    await writePrivate(dataDir, key, (temporary) => link(temporary, keyPath))
    return key
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const existing = await readPrivate(keyPath, 32)
    if (existing?.length !== 32) throw new Error('The provider credential vault master key is invalid')
    return existing
  }
}


export function validKey(value) {
  return typeof value === 'string' && value.length <= 4_096 && /^[\x21-\x7e]+$/.test(value)
}

export async function openCredentialFile(dataDir, filename, purpose) {
  const path = join(dataDir, filename)
  const aad = Buffer.from(purpose)
  let key
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  const data = await readPrivate(path, maxVaultLength)
  const getKey = () => key ??= masterKey(dataDir, join(dataDir, 'provider-master.key'), Boolean(data))
  let value
  if (data) {
    try {
      const { version, iv, tag, ciphertext } = JSON.parse(data.toString('utf8'))
      if (version !== 1 || !/^[a-zA-Z0-9_-]{16}$/.test(iv) || !/^[a-zA-Z0-9_-]{22}$/.test(tag) ||
          typeof ciphertext !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(ciphertext)) throw new Error()
      const decipher = createDecipheriv(algorithm, await getKey(), Buffer.from(iv, 'base64url'), { authTagLength: 16 })
      decipher.setAAD(aad)
      decipher.setAuthTag(Buffer.from(tag, 'base64url'))
      value = JSON.parse(Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8'))
    } catch {
      throw new Error('Could not decrypt the credential vault')
    }
  }

  return {
    value,
    async save(next) {
      const iv = randomBytes(12)
      const cipher = createCipheriv(algorithm, await getKey(), iv, { authTagLength: 16 })
      cipher.setAAD(aad)
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(next), 'utf8'), cipher.final()])
      const envelope = JSON.stringify({
        version: 1,
        iv: iv.toString('base64url'),
        tag: cipher.getAuthTag().toString('base64url'),
        ciphertext: ciphertext.toString('base64url'),
      })
      if (Buffer.byteLength(envelope) > maxVaultLength) throw new Error('Credential vault exceeded its size limit')
      await writePrivate(dataDir, envelope, (temporary) => rename(temporary, path))
    },
  }
}
