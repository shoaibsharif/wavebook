import { createFileRoute, Outlet } from '@tanstack/react-router'

export const Route = createFileRoute('/_workspace/invoices')({
  head: () => ({ meta: [{ title: 'Invoices' }] }),
  component: Outlet,
})
