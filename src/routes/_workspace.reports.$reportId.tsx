import { createFileRoute, notFound } from '@tanstack/react-router'
import { Share } from '../ui/Reports'
import { useWorkspace } from '../ui/Workspace'

export const Route = createFileRoute('/_workspace/reports/$reportId')({
  head: () => ({ meta: [{ title: 'Saved work log · WaveBook' }] }),
  component: SavedReport,
})

function SavedReport() {
  const { reportId } = Route.useParams()
  const { state } = useWorkspace()
  const publication = state.publications.find((p) => p.id === reportId)
  if (!publication) throw notFound()
  return (
    <Share
      key={reportId}
      clientId={publication.clientId}
      month={publication.report.month}
      publication={publication}
    />
  )
}
