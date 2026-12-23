import { defineConfig, bindings, exports } from 'cf/config'
import * as entrypoint from './src/server' with { type: 'cf-worker' }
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
      WAVEBOOK_ORIGIN: bindings.secret(),
      WAVEBOOK_TIMEZONE: bindings.secret(),
      WAVEBOOK_SETUP_KEY: bindings.secret(),
      WAVEBOOK_RECOVERY: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
    exports: { WorkspaceObject: exports.durableObject({ storage: 'sqlite' }) },
  },
}))
