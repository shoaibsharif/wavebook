import { createFileRoute, notFound, useRouter } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { useEffect, useRef, useState } from 'react'
import type { PublicClientPortal } from '../lib/types'
import { ClientPortal } from '../ui/ClientPortal'

export const Route = createFileRoute('/c/$token')({
  ssr: false,
  gcTime: 0,
  head: () => ({
    meta: [{ title: 'Client Portal' }],
    links: [{ rel: 'icon', href: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>' }],
  }),
  loader: async ({ params }): Promise<PublicClientPortal | null> => {
    if (!/^[A-Za-z0-9_-]{16,200}$/.test(params.token)) throw notFound()
    const response = await fetch(`/api/portal/${params.token}`, { credentials: 'omit' })
    if (response.status === 404) return null
    if (!response.ok) throw Error('Could not open this client portal.')
    return response.json()
  },
  pendingComponent: () => (
    <main className="main" role="status">
      Opening client portal…
    </main>
  ),
  notFoundComponent: () => <Unavailable />,
  errorComponent: () => <ErrorState />,
  component: ClientPortalRoute,
})

function ErrorState() {
  const router = useRouter()
  return <Unavailable message="Could not open this client portal." onRetry={() => void router.invalidate()} />
}

function Unavailable({
  message = 'This client portal is no longer available.',
  onRetry,
}: {
  message?: string
  onRetry?: () => void
}) {
  return (
    <main className="main stack">
      <p className="warning" role="alert">
        {message}
      </p>
      {onRetry && (
        <div>
          <Button className="btn" onClick={onRetry}>
            Try again
          </Button>
        </div>
      )}
    </main>
  )
}

function ClientPortalRoute() {
  const loaded = Route.useLoaderData()
  const { token } = Route.useParams()
  const [override, setOverride] = useState<{ token: string; value: PublicClientPortal | null } | null>(null)
  const seqRef = useRef(0)
  const appliedRef = useRef(0)
  const portal = override && override.token === token ? override.value : loaded

  useEffect(() => {
    let cancelled = false
    async function refresh() {
      if (document.hidden) return
      const seq = ++seqRef.current
      try {
        const response = await fetch(`/api/portal/${token}`, { credentials: 'omit' })
        if (cancelled || seq < appliedRef.current) return
        if (response.status === 404) {
          appliedRef.current = seq
          setOverride({ token, value: null })
          return
        }
        if (!response.ok) return
        const fresh = (await response.json()) as PublicClientPortal
        if (!cancelled && seq >= appliedRef.current) {
          appliedRef.current = seq
          setOverride({ token, value: fresh })
        }
      } catch {
        // Ignore transient background refresh errors.
      }
    }
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [token])

  if (!portal) return <Unavailable />
  return (
    <ClientPortal
      token={token}
      portal={portal}
      onPortalUpdated={(value) => {
        appliedRef.current = ++seqRef.current
        setOverride({ token, value })
      }}
    />
  )
}
