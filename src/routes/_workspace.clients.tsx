import { createFileRoute, Outlet } from '@tanstack/react-router'

export const Route = createFileRoute('/_workspace/clients')({
  head: () => ({ meta: [{ title: 'Clients' }] }),
  component: Outlet,
})
