import { useEffect, useState } from 'react'
import { Button } from '@ui-sdk/react/button'
import { Pause, Play, Timer, X } from 'lucide-react'
import type { ActiveTimer } from '../../lib/types'
import { formatHMM } from '../../lib/time'
import { Modal } from '../Account'
import { useTask } from '../shared'
import { useWorkspace } from '../Workspace'
import { EntryForm, internal } from './EntryForm'

function seconds(timer: ActiveTimer) {
  const elapsed = timer.running && timer.startedAt ? Date.now() - Date.parse(timer.startedAt) : 0
  return timer.accumulatedSeconds + Math.max(0, Math.floor(elapsed / 1000))
}

function Clock({ timer }: { timer: ActiveTimer }) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!timer.running) return
    const id = setInterval(() => tick((t) => t + 1), 250)
    return () => clearInterval(id)
  }, [timer.running])
  const elapsed = seconds(timer)
  return (
    <span role="timer">
      {formatHMM(Math.floor(elapsed / 60))}:{String(elapsed % 60).padStart(2, '0')}
    </span>
  )
}

export function LiveTimer() {
  const {
    state: { timer },
    status,
    run,
  } = useWorkspace()
  const { busy, act, error } = useTask()
  const [editing, setEditing] = useState(false)
  const [logged, setLogged] = useState(false)
  function persist(next: ActiveTimer | null) {
    void act(async () => {
      await run({ op: 'setTimer', timer: next })
      setLogged(false)
    })
  }
  async function log(active: ActiveTimer) {
    if (!logged) {
      const { clientId, projectId, serviceId, billable, note } = active
      const minutes = Math.ceil(seconds(active) / 60)
      if (!minutes) throw Error('Run the timer for at least one second before logging time.')
      await run({
        op: 'logTime',
        entry: { date: status.today, minutes, clientId, projectId, serviceId, billable, note },
      })
      // If clearing fails, retry only the second command.
      setLogged(true)
    }
    await run({ op: 'setTimer', timer: null })
    setLogged(false)
  }
  return (
    <>
      {!timer ? (
        <Button
          className="btn"
          disabled={busy}
          onClick={() =>
            persist({
              ...internal,
              note: '',
              billable: false,
              startedAt: new Date().toISOString(),
              accumulatedSeconds: 0,
              running: true,
            })
          }
        >
          <Play />
          Start timer
        </Button>
      ) : (
        <div className="row timer-pill">
          <Button
            className="row"
            aria-label="Edit timer details"
            title="Edit timer details"
            disabled={busy || logged}
            onClick={() => setEditing(true)}
          >
            <Timer size={17} />
            <Clock timer={timer} />
          </Button>
          <Button
            className="icon"
            aria-label={timer.running ? 'Pause' : 'Resume'}
            title={timer.running ? 'Pause' : 'Resume'}
            disabled={busy || logged}
            onClick={() =>
              persist({
                ...timer,
                running: !timer.running,
                startedAt: timer.running ? null : new Date().toISOString(),
                accumulatedSeconds: seconds(timer),
              })
            }
          >
            {timer.running ? <Pause size={16} /> : <Play size={16} />}
          </Button>
          <Button className="text-link" disabled={busy} onClick={() => act(() => log(timer))}>
            {logged ? 'Clear timer' : 'Log time'}
          </Button>
          <Button
            className="icon"
            aria-label="Discard"
            title="Discard"
            disabled={busy}
            onClick={() => persist(null)}
          >
            <X size={17} />
          </Button>
          {editing && (
            <Modal title="Timer details" onClose={() => setEditing(false)}>
              <EntryForm timer={timer} close={() => setEditing(false)} />
            </Modal>
          )}
        </div>
      )}
      {error}
    </>
  )
}
