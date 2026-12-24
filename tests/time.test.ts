import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildTimeInvoiceLines,
  entryBillableCents,
  formatDecimalHours,
  formatHMM,
  parseDurationMinutes,
  resolveEntryRate,
} from '../src/lib/time'
import { computeLineCents } from '../src/lib/invoice'
import { billing, client, project, service, entry } from './fixtures'

const ctx = {
  clients: [client],
  projects: [project],
  services: [service, { ...service, id: 's2', name: 'Build', rateCents: 11111 }],
  billing,
}
test('blank, zero, clock, decimal and unit durations stay distinct', () => {
  for (const raw of ['', '   ']) assert.equal(parseDurationMinutes(raw), null)
  for (const raw of ['0', '0:00', '0h', '0m']) assert.equal(parseDurationMinutes(raw), 0)
  for (const raw of ['1:30', '1.5', '1h 30m', '1h30m', '90m', '90 min', '0:90'])
    assert.equal(parseDurationMinutes(raw), 90)
  for (const [raw, minutes] of Object.entries({
    '0:45': 45,
    '2.25': 135,
    '2h': 120,
    '.25': 15,
    '0.333': 20,
    '100000m': 100000,
  }))
    assert.equal(parseDurationMinutes(raw), minutes)
  for (const raw of ['-1', '1:-15', 'NaN', 'Infinity', '1h garbage', '1.5.5', '100001m', '2000h', '1e2'])
    assert.equal(parseDurationMinutes(raw), undefined)
  assert.deepEqual([null, 0, 5, 90].map(formatHMM), ['', '0:00', '0:05', '1:30'])
  assert.deepEqual([null, 0, 15, 90].map(formatDecimalHours), ['', '0', '0.25', '1.5'])
})

test('rate precedence follows billing method, no-project and explicit overrides', () => {
  const inputs = { client, project, service, billing }
  for (const [billingMethod, source, rateCents] of [
    ['client_rate', 'client', 6000],
    ['project_rate', 'project', 7000],
    ['service_rate', 'service', 8000],
    ['flat_rate', 'flat', 0],
  ] as const) {
    assert.deepEqual(resolveEntryRate({ ...inputs, project: { ...project, billingMethod } }), {
      source,
      rateCents,
    })
  }
  assert.equal(resolveEntryRate({ ...inputs, project: null }).source, 'service')
  assert.equal(
    resolveEntryRate({ ...inputs, project: { rateCents: 0, billingMethod: 'project_rate' } }).source,
    'service',
  )
  assert.equal(resolveEntryRate({ ...inputs, service: { rateCents: 0 } }).source, 'project')
  assert.equal(
    resolveEntryRate({
      ...inputs,
      project: { rateCents: 0, billingMethod: 'flat_rate' },
      explicitRateCents: 3,
    }).source,
    'explicit',
  )
  assert.equal(resolveEntryRate({ client, billing, explicitRateCents: 0 }).source, 'client')
  assert.equal(resolveEntryRate({ billing }).source, 'business')
  assert.deepEqual(resolveEntryRate({ billing: { defaultHourlyRateCents: 0 } }), {
    source: 'none',
    rateCents: 0,
  })
})

test('entry values round half cents upwards with integer products', () => {
  assert.equal(entryBillableCents(null, 999), 0)
  assert.equal(entryBillableCents(-1, 999), 0)
  assert.equal(entryBillableCents(1, 30), 1)
  assert.equal(entryBillableCents(100000, 999999999), 1666666665000)
})

test('detailed lines put notes first with project and service below, skipping blanks and zeros', () => {
  const rows = buildTimeInvoiceLines(
    'detailed',
    [
      entry,
      { ...entry, id: 'n', minutes: 60, serviceId: null, projectId: null, note: 'Fix alert crons' },
      { ...entry, id: 'b', minutes: 30, note: '' },
      { ...entry, id: 'x', minutes: 1, serviceId: null, projectId: null, note: '' },
      { ...entry, id: 'y', minutes: 0 },
      { ...entry, id: 'z', minutes: null },
    ],
    ctx,
  )
  assert.equal(rows.length, 4)
  assert.deepEqual(rows[0], {
    id: 'line_1',
    title: 'Review',
    description: 'Web · Design',
    quantity: 1.5,
    unit: 'hrs',
    minutes: 90,
    rateCents: 8000,
    entryIds: ['e'],
  })
  assert.equal(rows[1].title, 'Fix alert crons')
  assert.equal(rows[1].description, '')
  assert.equal(rows[2].title, 'Web · Design')
  assert.equal(rows[2].description, 'Logged time on 2026-01-03')
  assert.equal(rows[3].title, 'Logged time on 2026-01-03')
  assert.equal(rows[3].description, '')
  assert.equal(rows[3].quantity, 0.0167)
  assert.equal(computeLineCents(rows[3]), 100)
})

test('grouped lines preserve per-entry rounding even for identical rates', () => {
  const tiny = { ...entry, minutes: 1 }
  const rows = buildTimeInvoiceLines(
    'grouped',
    [tiny, { ...tiny, id: 'b' }, { ...tiny, id: 'c', serviceId: 's2' }],
    ctx,
  )
  assert.equal(rows.length, 2)
  assert.equal(rows[0].description, '2026-01-03 · 0:01 · Review\n2026-01-03 · 0:01 · Review')
  assert.equal(rows[0].quantity, 2 / 60)
  assert.deepEqual(rows[0].entryIds, ['e', 'b'])
  assert.equal(rows[0].rateCents, 8000)
  assert.equal(computeLineCents(rows[0]), 266)
  assert.equal(entryBillableCents(2, 8000), 267)
})

test('simple blended lines exactly equal detailed lines across long entries and mixed rates', () => {
  const entries = Array.from({ length: 103 }, (_, i) => ({
    ...entry,
    id: 'id' + i,
    minutes: 10000 - i,
    serviceId: i % 2 ? 's' : 's2',
    date: i % 3 ? '2026-01-01' : '2026-01-29',
  }))
  const [simple] = buildTimeInvoiceLines('simple', entries, ctx)
  assert.equal(simple.description, '103 time entries from 2026-01-01 to 2026-01-29')
  assert.equal(simple.title, 'Web')
  assert.equal(simple.entryIds.length, 103)
  const total = buildTimeInvoiceLines('detailed', entries, ctx).reduce(
    (sum, line) => sum + computeLineCents(line),
    0,
  )
  assert.equal(computeLineCents(simple), total)
  assert.equal(buildTimeInvoiceLines('simple', [entry], ctx)[0].description, '1 time entry on 2026-01-03')
})
