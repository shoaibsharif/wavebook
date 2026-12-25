import { createFileRoute, redirect } from '@tanstack/react-router'
import type { FileRouteTypes } from '../routeTree.gen'

const bookmarks = new Map<string, FileRouteTypes['to']>([
  ['clients', '/clients'],
  ['work', '/time-tracking'],
  ['expenses', '/expenses'],
  ['reports', '/reports'],
  ['invoices', '/invoices'],
  ['settings', '/settings'],
] as const)

export const Route = createFileRoute('/')({
  ssr: false,
  beforeLoad: ({ location }) => {
    const to = bookmarks.get(location.hash) ?? '/time-tracking'
    throw redirect({ to, replace: true })
  },
})
