import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { verifyRecoveryKey } from '../src/server/recovery'

test('owner recovery accepts only the current key during its one-hour window', () => {
  const issued = Date.now()
  const key = randomBytes(32).toString('base64url')
  const digest = createHash('sha256').update(key).digest('hex')
  const binding = issued + ':' + digest
  assert.equal(verifyRecoveryKey(binding, key, issued), issued)
  assert.equal(verifyRecoveryKey(binding, key, issued + 3_599_999), issued)
  for (const invalid of [undefined, '', key, digest, binding + '0', issued + ':bad']) {
    assert.throws(() => verifyRecoveryKey(invalid, key, issued), /invalid, expired or already used/)
  }
  assert.throws(() => verifyRecoveryKey(binding, key + 'a', issued))
  assert.throws(() => verifyRecoveryKey(binding, key, issued - 1))
  assert.throws(() => verifyRecoveryKey(binding, key, issued + 3_600_000))
})
