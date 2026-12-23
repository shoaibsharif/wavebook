import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const target = process.argv[2]
if (process.argv.length !== 3 || !(target === '--local' || /^[a-z0-9][a-z0-9-]*$/.test(target))) {
  console.error('Usage: npm run recovery-key -- <worker-name>  or  npm run recovery-key -- --local')
  process.exit(1)
}

const issuedAt = Date.now()
const key = randomBytes(32).toString('base64url')
const binding = issuedAt + ':' + createHash('sha256').update(key).digest('hex')
const directory = join(homedir(), '.config', 'wavebook')
mkdirSync(directory, { recursive: true, mode: 0o700 })
const path = join(directory, (target === '--local' ? 'local' : target) + '-recovery-' + issuedAt + '.txt')
writeFileSync(path, key + '\n', { flag: 'wx', mode: 0o600 })

if (target === '--local') {
  const config = readFileSync('.dev.vars', 'utf8').replace(/^WAVEBOOK_RECOVERY=.*\n?/gm, '')
  writeFileSync('.dev.vars', config.trimEnd() + '\nWAVEBOOK_RECOVERY=' + binding + '\n')
  console.log('Restart the local server before using the key.')
} else {
  const cli = fileURLToPath(new URL('../node_modules/cf/bin/cf', import.meta.url))
  execFileSync(
    process.execPath,
    [
      cli,
      'workers',
      'secrets',
      'update',
      'WAVEBOOK_RECOVERY',
      '--worker',
      target,
      '--type',
      'secret_text',
      '--text',
      binding,
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  )
}

console.log('Private recovery key saved to', path)
console.log('Use once before', new Date(issuedAt + 60 * 60 * 1000).toISOString())
