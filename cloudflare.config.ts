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
    },
    exports: { WorkspaceObject: exports.durableObject({ storage: 'sqlite' }) },
  },
}))
