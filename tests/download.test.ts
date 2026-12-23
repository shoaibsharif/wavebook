import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, PDFPage, PDFName, PDFArray } from 'pdf-lib'
import { csv, invoicePdf, reportPdf } from '../src/lib/download.ts'
import type { Invoice, Report } from '../src/lib/types.ts'

// Record every string drawn so content can be asserted without parsing CID-encoded text.
const drawn: string[] = []
const original = PDFPage.prototype.drawText
PDFPage.prototype.drawText = function (text, options) {
  drawn.push(text)
  return original.call(this, text, options)
}
async function render<T>(fn: () => Promise<T>): Promise<{ out: T; text: string }> {
  drawn.length = 0
  const out = await fn()
  return { out, text: drawn.join('\n') }
}

const report = (rows = 3, extra: Partial<Report> = {}): Report => ({
  client: 'Ångström Labs 日本',
  month: '2026-11',
  version: 2,
  publishedAt: '2026-12-01T10:00:00Z',
  columns: [
    { id: 'date', label: 'Date', type: 'text' },
    { id: 'desc', label: 'Description', type: 'text' },
    { id: 'h', label: 'Hours', type: 'hours' },
    { id: 'prs', label: 'Pull requests', type: 'prs' },
  ],
  rows: Array.from({ length: rows }, (_, i) => [
    `2026-11-${String((i % 28) + 1).padStart(2, '0')}`,
    `Built feature ${i} — naïve café façade, résumé`,
    '1.50',
    [`https://github.com/acme/app/pull/${i + 1}`],
  ]),
  ...extra,
})

const invoice: Invoice = {
  id: 'inv_secret_id',
  publicationId: 'pub_secret_id',
  client: 'Ångström Labs 日本',
  month: '2026-11',
  version: 2,
  currency: 'USD',
  rateCents: 12500,
  minutes: 450,
  amountCents: 93750,
  status: 'issued',
  number: 'INV-0042',
  issuedAt: '2026-12-02T00:00:00Z',
  showHours: true,
  business: 'Wave Studio LLC\n1 Harbor Way',
  details: 'Pay by ACH within 14 days.',
}

const pages = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).getPageCount()

test('csv quotes, escapes and neutralises formulas', () => {
  const out = csv(
    report(0, {
      rows: [
        [
          '=HYPERLINK("http://x")',
          'a "quoted", line\nbreak',
          '2.00',
          ['https://github.com/a/b/pull/1', 'https://github.com/a/b/pull/2'],
        ],
        ['+1', '@SUM(A1)', '-3', []],
        ['\tx', '-1.5', '0.25', []],
      ],
    }),
  )
  assert.ok(out.startsWith('\uFEFF"Date","Description","Hours","Pull requests"\r\n'))
  assert.match(out, /"'=HYPERLINK\(""http:\/\/x""\)"/)
  assert.match(out, /"a ""quoted"", line\nbreak"/)
  assert.match(out, /"https:\/\/github.com\/a\/b\/pull\/1 https:\/\/github.com\/a\/b\/pull\/2"/)
  assert.match(out, /"'\+1","'@SUM\(A1\)","-3"/)
  assert.match(out, /"'\tx","'-1.5","0.25"/)
  assert.doesNotMatch(out, /Total/)
})

test('csv appends totals only when present', () => {
  const out = csv(report(2, { minutes: 180, prCount: 2 }))
  assert.ok(out.trimEnd().endsWith('"Total","","3.00","2"'))
  const hoursOnly = csv(report(1, { minutes: 90 }))
  assert.ok(hoursOnly.trimEnd().endsWith('"Total","","1.50",""'))
})

test('report pdf renders header, rows, totals and links', async () => {
  const { out, text } = await render(() => reportPdf(report(3, { minutes: 270, prCount: 3 })))
  assert.equal(new TextDecoder().decode(out.slice(0, 5)), '%PDF-')
  assert.equal(await pages(out), 1)
  for (const s of [
    'Wave',
    'Book',
    'WORK REPORT',
    'Ångström Labs 日本',
    'November 2026',
    'acme/app#1',
    '1.50',
    'TOTAL HOURS',
    '4.50',
    'PULL REQUESTS',
    '3 total',
    'Page 1 of 1',
  ])
    assert.ok(text.includes(s), `missing ${s}`)
  const doc = await PDFDocument.load(out)
  const annots = doc.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray)
  assert.equal(annots?.size(), 3)
})

test('report pdf omits totals when absent', async () => {
  const { text } = await render(() => reportPdf(report(2)))
  assert.ok(!text.includes('TOTAL HOURS') && !text.includes('PULL REQUESTS') && !text.includes('Total'))
})

test('report pdf paginates many rows and slices wide columns', async () => {
  const { out } = await render(() => reportPdf(report(120)))
  assert.ok((await pages(out)) >= 3)
  const columns = Array.from({ length: 12 }, (_, i) => ({
    id: `c${i}`,
    label: `Column number ${i}`,
    type: 'text' as const,
  }))
  const wide: Report = {
    ...report(0),
    columns,
    rows: [columns.map((_, i) => `value ${i} `.repeat(12)), columns.map(() => 'x'.repeat(400))],
  }
  const sliced = await render(() => reportPdf(wide))
  assert.ok((await pages(sliced.out)) >= 2)
  assert.match(sliced.text, /Part 1 of \d/)
  for (let i = 0; i < 12; i++) assert.ok(sliced.text.includes(`value ${i}`), `column ${i} not rendered`)
})

test('report pdf splits a single very tall row across pages', async () => {
  const tall = report(0, { rows: [['2026-11-01', 'word '.repeat(4000), '9.00', []]] })
  const { out } = await render(() => reportPdf(tall))
  assert.ok((await pages(out)) >= 2)
})

test('report pdf handles empty reports and odd input', async () => {
  const empty = await render(() => reportPdf(report(0)))
  assert.match(empty.text, /No entries for this period/)
  const odd = await render(() =>
    reportPdf(report(0, { rows: [['\u0000tab\there', '🎉 emoji', '', ['javascript:alert(1)']]] })),
  )
  assert.equal(await pages(odd.out), 1)
  const doc = await PDFDocument.load(odd.out)
  assert.equal(doc.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray)?.size() ?? 0, 0)
})

test('invoice pdf shows hours and rate only when showHours', async () => {
  const shown = await render(() => invoicePdf(invoice, 'https://wavebook.app/r/tok123'))
  for (const s of [
    'INVOICE',
    'INV-0042',
    'Dec 2, 2026',
    '$937.50',
    '7.50',
    '$125.00/h',
    'Wave Studio LLC',
    'Pay by ACH',
    'https://wavebook.app/r/tok123',
    'WORK LOG',
    'version 2',
  ])
    assert.ok(shown.text.includes(s), `missing ${s}`)
  assert.ok(!shown.text.includes('inv_secret_id') && !shown.text.includes('pub_secret_id'))
  assert.equal(await pages(shown.out), 1)

  const hidden = await render(() => invoicePdf({ ...invoice, showHours: false, details: '', business: '' }))
  assert.ok(hidden.text.includes('$937.50') && hidden.text.includes('INV-0042'))
  assert.ok(!drawn.includes('7.50'), 'leaked hours')
  for (const s of ['$125.00', 'Hours', 'Rate', 'WORK LOG', 'PAYMENT DETAILS', 'FROM'])
    assert.ok(!hidden.text.includes(s), `leaked ${s}`)
})

test('invoice pdf appends matching report and labels drafts', async () => {
  const { out, text } = await render(() =>
    invoicePdf(
      { ...invoice, status: 'draft', number: undefined, issuedAt: undefined },
      undefined,
      report(80),
    ),
  )
  assert.ok((await pages(out)) >= 3)
  assert.ok(
    text.includes('Draft — not issued') && text.includes('WORK REPORT') && text.includes('acme/app#80'),
  )
})

test('one-off exports do not claim a save date or version', async () => {
  const { text } = await render(() => reportPdf(report(1, { publishedAt: '', version: 0 })))
  assert.doesNotMatch(text, /Saved|Published|Version 0|v0/)
})

test('invoice details keep separate lines and strip control characters', async () => {
  const { text } = await render(() =>
    invoicePdf({ ...invoice, details: 'Pay\tby bank\u0000 transfer\nInclude the reference\u007f' }),
  )
  assert.ok(text.includes('Pay by bank transfer\nInclude the reference'))
})
