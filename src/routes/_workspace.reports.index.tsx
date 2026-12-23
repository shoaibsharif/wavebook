import { createFileRoute } from '@tanstack/react-router'
import { ReportsHub } from '../ui/ReportsHub'

export const Route = createFileRoute('/_workspace/reports/')({
  head: () => ({ meta: [{ title: 'Reports' }] }),
  component: ReportsHub,
})
