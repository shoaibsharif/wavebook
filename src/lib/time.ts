import type { BillingProfile, InvoiceLineItem } from './invoice'
import type { Client, Project, Service, TimeEntry } from './types'

export function parseDurationMinutes(raw: string): number | null | undefined {
  const input = raw.trim().toLowerCase()
  if (!input) return null
  const clock = /^(\d+):(\d+)$/.exec(input)
  const units = /^(?:(\d*\.?\d+)\s*(?:h|hrs?|hours?))?\s*(?:(\d+)\s*(?:m|mins?|minutes?))?$/.exec(input)
  let minutes: number
  if (clock) minutes = Number(clock[1]) * 60 + Number(clock[2])
  else if (/^\d*\.?\d+$/.test(input)) minutes = Number(input) * 60
  else if (units) minutes = Number(units[1] ?? 0) * 60 + Number(units[2] ?? 0)
  else return undefined
  const rounded = Math.round(minutes)
  return rounded <= 100_000 ? rounded : undefined
}

export function formatHMM(minutes: number | null) {
  return minutes === null ? '' : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`
}

export function formatDecimalHours(minutes: number | null) {
  return minutes === null ? '' : String(Number((minutes / 60).toFixed(2)))
}

export type BillingMethod = 'client_rate' | 'project_rate' | 'service_rate' | 'flat_rate'
export type TimeInvoiceFormat = 'detailed' | 'grouped' | 'simple'
const priority = {
  project_rate: ['project', 'service', 'client', 'business'],
  service_rate: ['service', 'project', 'client', 'business'],
  client_rate: ['client', 'project', 'service', 'business'],
  no_project: ['service', 'client', 'business'],
} as const

type RateInputs = {
  client?: Pick<Client, 'rateCents'> | null
  project?: Pick<Project, 'rateCents' | 'billingMethod'> | null
  service?: Pick<Service, 'rateCents'> | null
  billing: Pick<BillingProfile, 'defaultHourlyRateCents'>
  explicitRateCents?: number
}

export function resolveEntryRate({ client, project, service, billing, explicitRateCents }: RateInputs) {
  if (explicitRateCents !== undefined && explicitRateCents > 0)
    return { rateCents: explicitRateCents, source: 'explicit' } as const
  const method = project?.billingMethod ?? 'no_project'
  if (method === 'flat_rate') return { rateCents: 0, source: 'flat' } as const
  const rates = {
    client: client?.rateCents,
    project: project?.rateCents,
    service: service?.rateCents,
    business: billing.defaultHourlyRateCents,
  }
  for (const source of priority[method]) {
    const rateCents = rates[source] ?? 0
    if (rateCents > 0) return { rateCents, source }
  }
  return { rateCents: 0, source: 'none' } as const
}

export function entryBillableCents(minutes: number | null, rateCents: number) {
  return minutes == null || minutes <= 0 ? 0 : Number((BigInt(minutes) * BigInt(rateCents) + 30n) / 60n)
}

type TimeContext = Pick<RateInputs, 'billing' | 'explicitRateCents'> & {
  clients: Client[]
  projects: Project[]
  services: Service[]
}
type TimeLine = InvoiceLineItem & { entryIds: string[] }

export function buildTimeInvoiceLines(
  format: TimeInvoiceFormat,
  entries: TimeEntry[],
  ctx: TimeContext,
): TimeLine[] {
  const clients = new Map(ctx.clients.map((c) => [c.id, c]))
  const projects = new Map(ctx.projects.map((p) => [p.id, p]))
  const services = new Map(ctx.services.map((s) => [s.id, s]))
  const groups = new Map<
    string,
    { title: string; label: string; rows: { entry: TimeEntry; minutes: number; rate: number }[] }
  >()
  for (const [index, entry] of entries.entries()) {
    const { minutes, clientId, projectId, serviceId } = entry
    if (minutes === null || minutes <= 0) continue
    const project = projects.get(projectId ?? '')
    const service = services.get(serviceId ?? '')
    const { rateCents } = resolveEntryRate({
      client: clients.get(clientId ?? ''),
      project,
      service,
      billing: ctx.billing,
      explicitRateCents: ctx.explicitRateCents,
    })
    const key =
      format === 'detailed'
        ? String(index)
        : JSON.stringify([projectId, format === 'grouped' ? serviceId : null])
    const label = [project?.name, format !== 'simple' && service?.name].filter(Boolean).join(' · ')
    const title =
      [project?.name, format !== 'simple' && service?.name].filter(Boolean).join(' — ') || 'Services'
    const group = groups.get(key) ?? { title, label, rows: [] }
    group.rows.push({ entry, minutes, rate: rateCents })
    groups.set(key, group)
  }
  return Array.from(groups.values(), ({ title, label, rows }, index) => {
    const first = rows[0]
    const minutes = rows.reduce((sum, row) => sum + row.minutes, 0)
    const amount = rows.reduce((sum, row) => sum + BigInt(entryBillableCents(row.minutes, row.rate)), 0n)
    const sameRate = rows.every((row) => row.rate === first.rate)
    const rateCents = sameRate ? first.rate : Number((amount * 60n + BigInt(minutes) / 2n) / BigInt(minutes))
    let lineTitle = title
    let description: string
    if (format === 'detailed') {
      const note = first.entry.note.trim()
      if (note) {
        lineTitle = note
        description = label
      } else if (label) {
        lineTitle = label
        description = 'Logged time on ' + first.entry.date
      } else {
        lineTitle = 'Logged time on ' + first.entry.date
        description = ''
      }
    } else if (format === 'grouped') {
      description = rows
        .map(({ entry, minutes }) => [entry.date, formatHMM(minutes), entry.note].filter(Boolean).join(' · '))
        .join('\n')
    } else {
      const dates = rows.map((row) => row.entry.date).sort()
      const start = dates[0],
        end = dates[dates.length - 1]
      description =
        `${rows.length} time ${rows.length === 1 ? 'entry' : 'entries'} ` +
        (start === end ? `on ${start}` : `from ${start} to ${end}`)
    }
    // Even a single hourly rate can lose cents when the entries round individually.
    const override = !sameRate || entryBillableCents(minutes, rateCents) !== Number(amount)
    return {
      id: 'line_' + (index + 1),
      title: lineTitle,
      description,
      quantity: format === 'detailed' ? Number((minutes / 60).toFixed(4)) : minutes / 60,
      minutes,
      unit: 'hrs',
      rateCents,
      entryIds: rows.map((row) => row.entry.id),
      ...(override ? { amountOverrideCents: Number(amount) } : {}),
    }
  })
}
