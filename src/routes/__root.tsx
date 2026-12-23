import { Button } from '@ui-sdk/react/button'
import { createRootRoute, HeadContent, Link, Scripts } from '@tanstack/react-router'
import '@fontsource-variable/dm-sans'
import '@fontsource-variable/source-serif-4'
import '../ui/app.css'
import { Brand } from '../ui/shared'
export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'WaveBook · Time tracking and invoices' },
      { name: 'referrer', content: 'no-referrer' },
    ],
    links: [{ rel: 'icon', href: '/wave.svg' }],
  }),
  notFoundComponent: () => (
    <main className="auth">
      <Brand />
      <h1>Page not found</h1>
      <Link className="text-link" to="/time-tracking">
        Go to time tracking
      </Link>
    </main>
  ),
  errorComponent: ({ error }) => (
    <main className="auth">
      <Brand />
      <p className="warning" role="alert">
        {error instanceof Error ? error.message : 'Unable to open this page.'}
      </p>
      <Button className="btn" onClick={() => location.reload()}>
        Try again
      </Button>
    </main>
  ),
  shellComponent: ({ children }) => (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  ),
})
