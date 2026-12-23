import { createFileRoute } from '@tanstack/react-router'
import { Account, type Status } from '../ui/Account'
import { api } from '../ui/shared'

export const Route = createFileRoute('/connect')({
  ssr: false,
  gcTime: 0,
  head: () => ({ meta: [{ title: 'Connect to WaveBook' }] }),
  loader: () => api<Status>('status'),
  component: Connect,
})

function Connect() {
  return <Account status={Route.useLoaderData()} connect />
}
