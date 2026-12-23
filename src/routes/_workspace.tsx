import { createFileRoute } from '@tanstack/react-router'
import type { Workspace } from '../lib/types'
import { Account, type Status } from '../ui/Account'
import { api } from '../ui/shared'
import { WorkspaceLayout } from '../ui/Workspace'

export const Route = createFileRoute('/_workspace')({
  ssr: false,
  staleTime: Infinity,
  gcTime: 0,
  loader: async () => {
    const status = await api<Status>('status')
    if (!status.owner) return { status, state: null }
    return { status: { ...status, owner: status.owner }, state: await api<Workspace>('workspace') }
  },
  component: WorkspaceRoute,
})

function WorkspaceRoute() {
  const { status, state } = Route.useLoaderData()
  if (!state) return <Account status={status} connect={false} />
  return <WorkspaceLayout status={status} state={state} />
}
