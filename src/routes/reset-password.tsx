import { createFileRoute } from '@tanstack/react-router'
import { ResetPassword } from '../ui/Account'

export const Route = createFileRoute('/reset-password')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Reset password · WaveBook' }] }),
  component: ResetPassword,
})
