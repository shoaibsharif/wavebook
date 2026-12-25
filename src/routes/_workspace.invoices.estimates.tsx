import { createFileRoute, Outlet } from '@tanstack/react-router'

export const Route = createFileRoute('/_workspace/invoices/estimates')({
  head: () => ({ meta: [{ title: 'Estimates' }] }),
  component: Outlet,
})
