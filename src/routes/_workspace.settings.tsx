import { createFileRoute } from '@tanstack/react-router'
import { Settings } from '../ui/Account'
import { BillingSettings, Services } from '../ui/BillingSettings'
import { useWorkspace } from '../ui/Workspace'

export const Route = createFileRoute('/_workspace/settings')({
  head: () => ({ meta: [{ title: 'Settings' }] }),
  component: SettingsPage,
})

function SettingsPage() {
  const { status } = useWorkspace()
  return (
    <Settings status={status}>
      <BillingSettings />
      <Services />
    </Settings>
  )
}
