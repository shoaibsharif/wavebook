import { jwt } from 'better-auth/plugins/jwt'
import { mcp } from '@better-auth/mcp'

export const scopes = ['work:read', 'work:write', 'offline_access']
export function options(origin: string) {
  return {
    appName: 'WaveBook',
    baseURL: origin,
    telemetry: { enabled: false },
    disabledPaths: ['/token'],
    advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        resource: origin + '/api/mcp',
        loginPage: '/connect',
        consentPage: '/connect',
        grantTypes: ['authorization_code', 'refresh_token'],
        scopes,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultScopes: scopes,
        clientRegistrationAllowedScopes: scopes,
        clientRegistrationDefaultApplicationType: 'infer',
      }),
    ],
  }
}
