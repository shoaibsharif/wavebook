import { createFileRoute, Outlet } from '@tanstack/react-router'

export const Route = createFileRoute('/_workspace/invoices/recurring')({
  head: () => ({ meta: [{ title: 'Recurring invoices' }] }),
  component: Outlet,
})
