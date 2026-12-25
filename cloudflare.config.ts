import { existsSync, readFileSync } from 'node:fs'
import { defineConfig, bindings, exports } from 'cf/config'
import * as entrypoint from './src/server' with { type: 'cf-worker' }

// Declare secrets only in local development/preview so Vite loads .dev.vars locally
// while one-click Deploy to Cloudflare succeeds on a new Worker before secrets are added.
const localSecrets = {
  WAVEBOOK_ORIGIN: bindings.secret(),
  WAVEBOOK_TIMEZONE: bindings.secret(),
  WAVEBOOK_SETUP_KEY: bindings.secret(),
  WAVEBOOK_RECOVERY: bindings.secret(),
  BETTER_AUTH_SECRET: bindings.secret(),
}

function readLocalDevVars(): Record<string, string> {
  if (!existsSync('.dev.vars')) return {}
  const out: Record<string, string> = {}
  for (const line of readFileSync('.dev.vars', 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    let val = trimmed.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    if (val) out[key] = val
  }
  return out
}

// Optional email bindings are kept outside required bindings.secret() so zero-config deploys
// and local dev without Resend emit zero missing-secret warnings.
function optionalLocalEmailEnv(mode: string): Record<string, ReturnType<typeof bindings.text>> {
  if (mode !== 'development' && mode !== 'preview') return {}
  const isTest = mode === 'development' && !!process.env.WAVEBOOK_TEST
  const devVars = isTest ? {} : readLocalDevVars()
  const out: Record<string, ReturnType<typeof bindings.text>> = {}
  const apiKey = process.env.RESEND_API_KEY?.trim() || devVars.RESEND_API_KEY?.trim()
  const emailFrom = process.env.WAVEBOOK_EMAIL_FROM?.trim() || devVars.WAVEBOOK_EMAIL_FROM?.trim()
  const resendUrl = isTest ? process.env.WAVEBOOK_RESEND_URL?.trim() : undefined
  // P2-S8: Never bind RESEND_API_KEY in test-* workspaces unless WAVEBOOK_RESEND_URL is also set.
  if (apiKey && (!isTest || resendUrl)) out.RESEND_API_KEY = bindings.text(apiKey)
  if (emailFrom && (!isTest || resendUrl)) out.WAVEBOOK_EMAIL_FROM = bindings.text(emailFrom)
  if (resendUrl) out.WAVEBOOK_RESEND_URL = bindings.text(resendUrl)
  return out
}

export default defineConfig(({ mode }) => ({
  worker: {
    name: 'wavebook',
    entrypoint,
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat'],
    env: {
      WORKSPACE_ID: bindings.text(
        mode === 'development' && process.env.WAVEBOOK_TEST
          ? 'test-' + process.env.WAVEBOOK_TEST
          : 'business',
      ),
      ...(mode === 'development' || mode === 'preview' ? localSecrets : {}),
      ...optionalLocalEmailEnv(mode),
    },
    exports: { WorkspaceObject: exports.durableObject({ storage: 'sqlite' }) },
  },
}))
