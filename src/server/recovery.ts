import { createHash, timingSafeEqual } from 'node:crypto'
import { APIError, createAuthEndpoint } from 'better-auth/api'
import { z } from 'zod'

const lifetime = 60 * 60 * 1000
const invalidKey = () =>
  new APIError('BAD_REQUEST', { message: 'This recovery key is invalid, expired or already used.' })

export function verifyRecoveryKey(binding: string | undefined, key: string, now: number) {
  const match = /^(\d{13}):([a-f0-9]{64})$/.exec(binding ?? '')
  if (!match) throw invalidKey()
  const issuedAt = Number(match[1])
  const digest = createHash('sha256').update(key).digest()
  if (issuedAt > now || now - issuedAt >= lifetime || !timingSafeEqual(digest, Buffer.from(match[2], 'hex')))
    throw invalidKey()
  return issuedAt
}

export function ownerRecovery(binding: string | undefined, storage: DurableObjectStorage) {
  return {
    id: 'owner-recovery',
    endpoints: {
      recoverOwner: createAuthEndpoint(
        '/recover-owner',
        {
          method: 'POST',
          body: z.object({ key: z.string().trim().max(128), newPassword: z.string().min(12).max(128) }),
        },
        async (ctx) => {
          const issuedAt = verifyRecoveryKey(binding, ctx.body.key, Date.now())
          const { sql } = storage
          const [owner] = sql.exec<{ id: string }>('SELECT id FROM user LIMIT 1').toArray()
          if (!owner) throw invalidKey()
          const password = await ctx.context.password.hash(ctx.body.newPassword)
          storage.transactionSync(() => {
            const now = Date.now()
            if (now - issuedAt >= lifetime) throw invalidKey()
            // A credential update consumes this key, including a concurrent reset or a change in Settings.
            const result = sql.exec(
              "UPDATE account SET password = ?, updated_at = ? WHERE user_id = ? AND provider_id = 'credential' AND updated_at < ?",
              password,
              now,
              owner.id,
              issuedAt,
            )
            if (result.rowsWritten !== 1) throw invalidKey()
            sql.exec('DELETE FROM session WHERE user_id = ?', owner.id)
            sql.exec('DELETE FROM oauth_consent WHERE user_id = ?', owner.id)
            sql.exec('DELETE FROM wb_mcp_consents')
            sql.exec('DELETE FROM oauth_access_token WHERE user_id = ?', owner.id)
            sql.exec('DELETE FROM oauth_refresh_token WHERE user_id = ?', owner.id)
            sql.exec('DELETE FROM verification')
          })
          return ctx.json({ ok: true })
        },
      ),
    },
  }
}
