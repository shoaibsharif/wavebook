import { writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
const token = () => randomBytes(32).toString('base64url')
const config = [
  'WAVEBOOK_ORIGIN=http://127.0.0.1:5173',
  'WAVEBOOK_TIMEZONE=' + Intl.DateTimeFormat().resolvedOptions().timeZone,
  'WAVEBOOK_SETUP_KEY=' + token(),
  'BETTER_AUTH_SECRET=' + token(),
]
try {
  await writeFile('.dev.vars', config.join('\n') + '\n', { flag: 'wx', mode: 0o600 })
  console.log('Created private .dev.vars. Use its WAVEBOOK_SETUP_KEY in the setup form.')
} catch (e) {
  if (e.code !== 'EEXIST') throw e
}
