import { createFileRoute } from '@tanstack/react-router'
import { Settings } from '../ui/Account'
import { useWorkspace } from '../ui/Workspace'

export const Route = createFileRoute('/_workspace/settings')({
  head: () => ({ meta: [{ title: 'Settings · WaveBook' }] }),
  component: SettingsPage,
})

function SettingsPage() {
  const { status } = useWorkspace()
  return <Settings status={status} />
}
