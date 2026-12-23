import { createRootRoute, HeadContent, Outlet, Scripts } from '@tanstack/react-router'
import '@fontsource-variable/dm-sans'
import '@fontsource-variable/source-serif-4'
import '../ui/app.css'
export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'WaveBook · Work logs' },
      { name: 'referrer', content: 'no-referrer' },
    ],
    links: [{ rel: 'icon', href: '/wave.svg' }],
  }),
  component: () => (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <Outlet />
        <Scripts />
      </body>
    </html>
  ),
})
