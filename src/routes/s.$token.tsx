import { useEffect } from 'react'
import { createFileRoute, notFound, useRouter } from '@tanstack/react-router'
import type { Report } from '../lib/types'
import { PublicPage } from '../ui/Reports'
import { Brand } from '../ui/shared'

export const Route = createFileRoute('/s/$token')({
  ssr: false,
  gcTime: 0,
  head: () => ({ meta: [{ title: 'Shared work log · WaveBook' }] }),
  loader: async ({ params }) => {
    if (!/^[a-zA-Z0-9_-]+$/.test(params.token)) throw notFound()
    const response = await fetch('/api/shared/' + params.token)
    if (response.status === 404) return null
    if (!response.ok) throw Error('Could not open this work log.')
    return (await response.json()) as Report
  },
  component: SharedReport,
})

function SharedReport() {
  const report = Route.useLoaderData()
  const router = useRouter()
  useEffect(() => {
    const check = () => {
      if (!document.hidden) void router.invalidate()
    }
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [router])
  return (
    <>
      <header className="bar">
        <Brand />
      </header>
      <main className="main">
        {report ? (
          <PublicPage report={report} />
        ) : (
          <p className="warning" role="alert">
            This report is no longer available.
          </p>
        )}
      </main>
    </>
  )
}
