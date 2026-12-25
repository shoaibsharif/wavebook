import test from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, PDFPage, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import { buildBusinessReport, type BusinessReport } from '../src/lib/analytics'
import { bulkInvoicesZip, businessReportPdf, estimatePdf, invoicePdf } from '../src/lib/download'
import { buildInitialDesign, buildInitialEstimateDesign } from '../src/lib/invoice'
import type { Estimate, Invoice, PublicEstimate, PublicInvoice } from '../src/lib/types'
import { crc32 } from '../src/lib/zip'
import { billing, client, line, entry, project, service } from './fixtures'

function parseZipEntries(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const decoder = new TextDecoder()
  const eocd = bytes.length - 22
  assert.equal(view.getUint32(eocd, true), 0x06054b50)
  const count = view.getUint16(eocd + 10, true)
  const cdOffset = view.getUint32(eocd + 16, true)
  const files: { name: string; data: Uint8Array }[] = []
  let pos = cdOffset
  for (let i = 0; i < count; i++) {
    assert.equal(view.getUint32(pos, true), 0x02014b50)
    const crc = view.getUint32(pos + 16, true)
    const size = view.getUint32(pos + 20, true)
    const nameLen = view.getUint16(pos + 28, true)
    const localOffset = view.getUint32(pos + 42, true)
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen))
    pos += 46 + nameLen
    assert.equal(view.getUint32(localOffset, true), 0x04034b50)
    const localNameLen = view.getUint16(localOffset + 26, true)
    const localExtraLen = view.getUint16(localOffset + 28, true)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const data = bytes.subarray(dataStart, dataStart + size)
    assert.equal(crc32(data), crc)
    files.push({ name, data })
  }
  return files
}

const today = '2026-12-01'
const design = buildInitialDesign({ client, billing, today, lineItems: [line] })
const shared: PublicInvoice = {
  client: client.name,
  status: 'issued',
  number: 'INV-0042',
  issuedAt: today + 'T00:00:00Z',
  today,
  currency: 'USD',
  showHours: true,
  business: 'Northwind',
  details: 'Pay by ACH',
  design,
  amountCents: 15000,
  paidTotalCents: 0,
  balanceDueCents: 15000,
  payments: [],
}

async function render(invoice: Invoice | PublicInvoice | BusinessReport) {
  // The subset font encodes glyph indices, so inspect the strings at the draw boundary.
  const drawn: string[] = []
  const original = PDFPage.prototype.drawText
  PDFPage.prototype.drawText = function (text, options) {
    drawn.push(text)
    return original.call(this, text, options)
  }
  try {
    const bytes = 'kind' in invoice ? await businessReportPdf(invoice) : await invoicePdf(invoice, today)
    const doc = await PDFDocument.load(bytes, { updateMetadata: false })
    const text = drawn.join(' ')
    if ('kind' in invoice)
      for (const page of doc.getPages()) assert.deepEqual(page.getSize(), { width: 792, height: 612 })
    assert.doesNotMatch(
      [doc.getTitle(), doc.getProducer(), doc.getCreator(), text].join(' '),
      /Wave\s*Book|private/i,
    )
    const objects = doc.context.enumerateIndirectObjects().map(([, obj]) => obj)
    const resources = objects
      .map((obj) => (obj instanceof PDFRawStream ? obj.dict.toString() : obj.toString()))
      .join(' ')
    const streams = objects.filter(
      (obj): obj is PDFRawStream =>
        obj instanceof PDFRawStream && !obj.dict.toString().includes('/Subtype /Image'),
    )
    const content = streams
      .map((obj) => Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1'))
      .join(' ')
    return { text, pages: doc.getPageCount(), resources, content }
  } finally {
    PDFPage.prototype.drawText = original
  }
}

test('internal invoice prints client-facing fields and labels with no branding, payment block when unpaid, or private notes', async () => {
  const invoice: Invoice = {
    ...shared,
    design: { ...design, totalLabel: 'Balance', notes: 'Much appreciated', footer: 'Northwind LLC' },
    id: 'private',
    revision: 1,
    clientId: 'private',
    entryIds: ['private'],
    expenseIds: [],
    payments: [],
    activeLink: true,
    paymentLinkMode: 'inherit',
    paymentUrl: '',
    remindersPaused: false,
  }
  const { text, pages } = await render(invoice)
  assert.equal(pages, 1)
  for (const needle of [
    'INV-0042',
    'Agency',
    'Northwind',
    'Strategy',
    'Discovery',
    '1.5 hrs',
    '$100.00',
    'Balance $150.00',
    'Pay by ACH',
    'Much appreciated',
    'Northwind LLC',
  ])
    assert(text.includes(needle), needle)
  assert.doesNotMatch(text, /Amount Paid|Balance Due|Payments/)
})

test('public invoice hides hours and rate when disabled, including on continuation pages', async () => {
  const { text, pages } = await render({
    ...shared,
    showHours: false,
    design: { ...design, lineItems: [{ ...line, description: 'Long line\n'.repeat(90) + 'Résumé' }] },
  })
  assert(pages > 1)
  assert.match(text, /Résumé/)
  assert.match(text, /\$150\.00/)
  assert.doesNotMatch(text, /Quantity|Rate|1\.5 hrs|\$100\.00/)
})

test('plain leaves the top left empty and honors cleared fields, hidden units and custom labels', async () => {
  const { text, content } = await render({
    ...shared,
    business: '',
    design: {
      ...design,
      title: 'INVOICE',
      businessName: 'Hidden sender',
      billTo: '',
      showUnit: false,
      columnLabels: { description: 'Service', quantity: 'Count', rate: 'Price', amount: 'Value' },
      detailsLabel: 'Bank instructions',
      notes: 'Hello',
      notesLabel: 'Memo',
      subtitle: 'Milestone',
      poNumber: 'PO-7',
    },
  })
  assert.doesNotMatch(text, /Hidden sender|Agency|From|Bill to|hrs/)
  assert.doesNotMatch(content, /612 0 l/)
  for (const needle of [
    'INVOICE',
    'Milestone',
    'PO-7',
    'Service Count Price Value',
    'Bank instructions',
    'Memo Hello',
    'Page 1 of 1',
  ])
    assert(text.includes(needle), needle)
})

const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
test('modern PDF embeds a PNG and renders a discounted, taxed and paid invoice', async () => {
  const { text, resources, content } = await render({
    ...shared,
    paidAt: today,
    amountCents: 14614,
    paidTotalCents: 14614,
    balanceDueCents: 0,
    payments: [{ amountCents: 14614, paidAt: today, method: 'bank_transfer' }],
    design: {
      ...design,
      template: 'modern',
      accent: '#236789',
      headerStyle: 'logo',
      logoDataUrl: png,
      discount: { type: 'percent', value: 10, label: 'Partner' },
      tax: { label: 'Sales Tax', rate: 8.25, taxNumber: 'OR-12345' },
      lineItems: [{ ...line, description: 'Discovery\nResearch' }],
    },
  })
  assert.match(resources, /\/Subtype \/Image/)
  assert.match(content, /612 0 l/)
  for (const needle of [
    'Paid',
    'Amount Paid (USD)',
    'Discovery Research',
    'Subtotal $150.00',
    'Partner (10%) −$15.00',
    'Sales Tax (8.25%)',
    'OR-12345',
    '$11.14',
    'Total paid $146.14',
    'Balance Due $0.00',
    'Payments',
    `${today} · Bank transfer $146.14`,
  ])
    assert(text.includes(needle), needle)
  assert.doesNotMatch(text, /Amount Due/)
})

test('partially paid invoice PDF shows Amount Paid, Balance Due, and payment history without private notes', async () => {
  const invoice: Invoice = {
    ...shared,
    design,
    id: 'private',
    revision: 2,
    clientId: 'private',
    entryIds: [],
    expenseIds: [],
    activeLink: true,
    paymentLinkMode: 'inherit',
    paymentUrl: '',
    remindersPaused: false,
    paidTotalCents: 5000,
    balanceDueCents: 10000,
    payments: [
      {
        id: 'private-pay',
        invoiceId: 'private',
        amountCents: 5000,
        paidAt: today,
        method: 'bank_transfer',
        note: 'private owner deposit note',
      },
    ],
  }
  const { text } = await render(invoice)
  for (const needle of [
    'Partially paid',
    'Balance Due (USD)',
    'Total $150.00',
    'Amount Paid −$50.00',
    'Balance Due $100.00',
    'Payments',
    `${today} · Bank transfer $50.00`,
  ])
    assert(text.includes(needle), needle)
  assert.doesNotMatch(text, /private owner deposit note|private-pay/)
})

test('partially paid PublicInvoice PDF shows Amount Paid, Balance Due, and payment history without branding', async () => {
  const { text } = await render({
    ...shared,
    paidTotalCents: 6000,
    balanceDueCents: 9000,
    payments: [{ amountCents: 6000, paidAt: today, method: 'card' }],
  })
  for (const needle of [
    'Partially paid',
    'Balance Due (USD)',
    'Total $150.00',
    'Amount Paid −$60.00',
    'Balance Due $90.00',
    'Payments',
    `${today} · Card $60.00`,
  ])
    assert(text.includes(needle), needle)
})

test('multi-payment paid invoice paginates cleanly with afterTotal and payment history', async () => {
  const { text, pages } = await render({
    ...shared,
    paidAt: '2026-12-10',
    paidTotalCents: 15000,
    balanceDueCents: 0,
    payments: Array.from({ length: 12 }, (_, i) => ({
      amountCents: i === 11 ? 1800 : 1200,
      paidAt: `2026-12-${String(i + 1).padStart(2, '0')}`,
      method: i % 2 ? 'card' : 'bank_transfer',
    })),
    design: {
      ...design,
      lineItems: [{ ...line, description: 'Work line\n'.repeat(42) + 'Final deliverable' }],
    },
  })
  assert(pages >= 2)
  assert(text.includes('Total paid $150.00'))
  assert(text.includes('Balance Due $0.00'))
  assert(text.includes('Payments'))
  assert(text.includes('2026-12-01 · Bank transfer $12.00'))
  assert(text.includes('2026-12-12 · Card $18.00'))
})

for (const font of ['serif', 'mono'] as const) {
  test('classic ' + font + ' uses Unicode fallback, fixed discount and repeated headers', async () => {
    const { text, resources, content, pages } = await render({
      ...shared,
      amountCents: 14000,
      design: {
        ...design,
        template: 'classic',
        font,
        headerStyle: 'name',
        businessName: 'Ångström Labs 日本',
        discount: { type: 'fixed', value: 1000, label: 'Credit' },
        footer: 'Thank you',
        lineItems: [{ ...line, description: 'Work\n'.repeat(120) + 'Завершено' }],
      },
    })
    assert(pages >= 3)
    assert.match(resources, font === 'serif' ? /Times-Roman/ : /Courier/)
    assert.match(resources, /NotoSans/)
    assert.match(text, /Ångström Labs/)
    assert.match(content, /<65E5672C> Tj/i)
    assert.match(text, /Завершено/)
    assert.match(text, /Credit −\$10.00 Total \$140.00/)
    assert.equal(text.match(/Description Quantity Rate Amount/g)?.length, pages)
    assert.equal(text.match(/Thank you/g)?.length, pages)
    assert(text.includes('Page ' + pages + ' of ' + pages))
  })
}

test('landscape business PDF repeats headers and plain footers across long rows without branding', async () => {
  const report = buildBusinessReport(
    'time-entry-details',
    {
      clients: [client],
      projects: [project],
      services: [service],
      timer: null,
      invoices: [],
      estimates: [],
      recurringSchedules: [],
      emailDeliveries: [],
      capabilities: { emailConfigured: false, envEmailFrom: '', emailHealth: {} },
      revision: 1,
      billing: { ...billing, businessName: 'Northwind' },
      expenses: [],
      entries: Array.from({ length: 60 }, (_, i) => ({
        ...entry,
        id: String(i),
        note: i === 12 ? 'Review\n'.repeat(90) + 'Résumé terminé' : 'Design meeting',
      })),
    },
    today,
    { from: '', to: '', clientId: '', currency: 'EUR' },
  )
  const { text, pages, content, resources } = await render(report)
  assert(pages > 3)
  assert.doesNotMatch(text + content + resources, /Wave\s*Book/i)
  assert.equal(text.match(/Date Client Project Service Note Status Duration Rate Value/g)?.length, pages)
  assert.equal(text.match(/Northwind · Time Entry Details · All time/g)?.length, pages)
  assert.match(text, /Résumé terminé/)
  assert.match(text, /Total 90:00 €7,200.00/)
  assert(text.includes('Page ' + pages + ' of ' + pages))
})

test('estimate PDF renders EST number, Valid until, Estimate Total, Scope & terms and Accepted badge with zero branding', async () => {
  const estDesign = buildInitialEstimateDesign({ client, billing, today, lineItems: [line] })
  const pubEstimate: PublicEstimate = {
    revision: 2,
    client: client.name,
    status: 'accepted',
    number: 'EST-0007',
    sentAt: today + 'T00:00:00Z',
    respondedAt: today + 'T02:00:00Z',
    responderName: 'Jane Doe',
    responseSource: 'client',
    today,
    currency: 'USD',
    showHours: true,
    business: 'Northwind Studio',
    details: 'Two-week discovery phase.',
    design: estDesign,
    amountCents: 15000,
  }
  const drawn: string[] = []
  const original = PDFPage.prototype.drawText
  PDFPage.prototype.drawText = function (text, options) {
    drawn.push(text)
    return original.call(this, text, options)
  }
  try {
    const bytes = await estimatePdf(pubEstimate)
    const doc = await PDFDocument.load(bytes, { updateMetadata: false })
    const text = drawn.join(' ')
    assert.doesNotMatch([doc.getTitle(), doc.getProducer(), doc.getCreator(), text].join(' '), /Wave\s*Book/i)
    for (const needle of [
      'ESTIMATE',
      'EST-0007',
      'Valid until',
      'Accepted',
      'Estimate Total (USD)',
      'Scope & terms',
      'Two-week discovery phase.',
      '$150.00',
    ]) {
      assert(text.includes(needle), needle)
    }
  } finally {
    PDFPage.prototype.drawText = original
  }

  // Converted internal estimate displays Accepted (not internal Invoiced) on client-facing PDF (P4-S13).
  const internalConverted: Estimate = {
    id: 'est-private-id',
    revision: 3,
    clientId: client.id,
    client: client.name,
    status: 'accepted',
    number: 'EST-0008',
    sentAt: today + 'T00:00:00Z',
    convertedInvoiceId: 'inv-private-id',
    activeLink: true,
    currency: 'USD',
    showHours: true,
    business: 'Northwind Studio',
    details: '',
    design: estDesign,
    amountCents: 15000,
  }
  const internalDrawn: string[] = []
  PDFPage.prototype.drawText = function (text, options) {
    internalDrawn.push(text)
    return original.call(this, text, options)
  }
  try {
    const internalBytes = await estimatePdf(internalConverted, today)
    assert.equal(Buffer.from(internalBytes).subarray(0, 5).toString(), '%PDF-')
    const internalText = internalDrawn.join(' ')
    assert(internalText.includes('Accepted'), 'expected Accepted badge on converted estimate PDF')
    assert.doesNotMatch(internalText, /Invoiced|Wave\s*Book|private/i)
  } finally {
    PDFPage.prototype.drawText = original
  }
})

test('bulkInvoicesZip creates valid ZIP, reports partial failures, and downloads nothing on Cancel', async () => {
  const inv1: Invoice = {
    ...shared,
    design,
    id: 'inv-1',
    revision: 1,
    clientId: client.id,
    number: 'INV-0001',
    entryIds: [],
    expenseIds: [],
    payments: [],
    activeLink: false,
    paymentLinkMode: 'inherit',
    paymentUrl: '',
    remindersPaused: false,
  }
  const inv2: Invoice = { ...inv1, id: 'inv-2', number: 'INV-0002' }
  const inv3: Invoice = { ...inv1, id: 'inv-3', number: 'INV-0003' }

  const progress: [number, number][] = []
  const ok = await bulkInvoicesZip([inv1, inv2], today, {
    onProgress: (done, total) => progress.push([done, total]),
  })
  assert.equal(ok.cancelled, false)
  assert.equal(ok.succeeded, 2)
  assert.equal(ok.failed.length, 0)
  assert(ok.zip && ok.zip.length > 100)
  assert.deepEqual(progress, [
    [1, 2],
    [2, 2],
  ])
  const okEntries = parseZipEntries(ok.zip)
  assert.deepEqual(
    okEntries.map((e) => e.name),
    ['INV-0001-Agency.pdf', 'INV-0002-Agency.pdf'],
  )
  for (const entry of okEntries) {
    assert.equal(Buffer.from(entry.data).subarray(0, 5).toString(), '%PDF-')
  }

  // Partial failure: inv2 throws, inv1 and inv3 still package cleanly.
  const partial = await bulkInvoicesZip([inv1, inv2, inv3], today, {
    renderPdf: async (inv, d, opts) => {
      if (inv.id === 'inv-2') throw new Error('corrupt logo')
      return invoicePdf(inv, d, opts)
    },
  })
  assert.equal(partial.cancelled, false)
  assert.equal(partial.succeeded, 2)
  assert.equal(partial.failed.length, 1)
  assert.equal(partial.failed[0].label, 'INV-0002')
  assert(partial.zip)
  assert.deepEqual(
    parseZipEntries(partial.zip).map((e) => e.name),
    ['INV-0001-Agency.pdf', 'INV-0003-Agency.pdf'],
  )

  // All-fail returns zip: null with every failure reported (P4-S14).
  const allFailed = await bulkInvoicesZip([inv1, inv2], today, {
    renderPdf: async () => {
      throw new Error('render broken')
    },
  })
  assert.equal(allFailed.cancelled, false)
  assert.equal(allFailed.succeeded, 0)
  assert.equal(allFailed.failed.length, 2)
  assert.equal(allFailed.zip, null)

  // Cancel aborts mid-batch and produces zip: null.
  const controller = new AbortController()
  const aborted = await bulkInvoicesZip([inv1, inv2, inv3], today, {
    signal: controller.signal,
    onProgress: (done) => {
      if (done === 1) controller.abort()
    },
  })
  assert.equal(aborted.cancelled, true)
  assert.equal(aborted.zip, null)

  // Cancel on the final item still discards the archive and returns zip: null (P4-S14).
  const lastController = new AbortController()
  const abortedLast = await bulkInvoicesZip([inv1, inv2, inv3], today, {
    signal: lastController.signal,
    onProgress: (done, total) => {
      if (done === total) lastController.abort()
    },
  })
  assert.equal(abortedLast.cancelled, true)
  assert.equal(abortedLast.zip, null)
})

test('invoice PDF with non-taxable expense line shows (Non-taxable), Taxable subtotal, and excludes expense from tax', async () => {
  const consulting = { ...line, id: 'l-time', quantity: 1, rateCents: 100000 }
  const reimbursement = {
    id: 'l-exp',
    title: 'Mileage: Onsite visit',
    description: '2026-12-01 · 120 mi @ $0.725/mi',
    quantity: 1,
    unit: '',
    rateCents: 8700,
    taxable: false,
  }
  const mixedDesign = {
    ...design,
    tax: { label: 'Sales Tax', rate: 10, taxNumber: 'OR-99' },
    lineItems: [consulting, reimbursement],
  }
  const { text } = await render({
    ...shared,
    design: mixedDesign,
    amountCents: 118700,
    balanceDueCents: 118700,
  })
  for (const needle of [
    'Mileage: Onsite visit',
    '120 mi @ $0.725/mi',
    '(Non-taxable)',
    'Subtotal $1,087.00',
    'Taxable subtotal $1,000.00',
    'Sales Tax (10%)',
    '$100.00',
    'Total $1,187.00',
  ]) {
    assert(text.includes(needle), needle)
  }
})

test('Profit & Loss PDF renders 4-col and 5-col comparison modes with subtitleNote and mileage footnote', async () => {
  const paidInv: Invoice = {
    ...shared,
    design,
    id: 'inv-pnl-1',
    revision: 1,
    clientId: client.id,
    entryIds: [],
    expenseIds: [],
    activeLink: false,
    paymentLinkMode: 'inherit',
    paymentUrl: '',
    remindersPaused: false,
    paidTotalCents: 100000,
    balanceDueCents: 0,
    amountCents: 100000,
    payments: [
      {
        id: 'pay-1',
        invoiceId: 'inv-pnl-1',
        amountCents: 100000,
        paidAt: '2026-06-15',
        method: 'bank_transfer',
        note: '',
      },
    ],
  }
  const prevInv: Invoice = {
    ...paidInv,
    id: 'inv-pnl-2',
    payments: [
      {
        id: 'pay-2',
        invoiceId: 'inv-pnl-2',
        amountCents: 80000,
        paidAt: '2025-06-15',
        method: 'bank_transfer',
        note: '',
      },
    ],
  }
  const ws = {
    clients: [client],
    projects: [project],
    services: [service],
    entries: [],
    timer: null,
    invoices: [paidInv, prevInv],
    estimates: [],
    recurringSchedules: [],
    emailDeliveries: [],
    capabilities: { emailConfigured: false, envEmailFrom: '', emailHealth: {} },
    revision: 1,
    billing: { ...billing, businessName: 'Northwind' },
    expenses: [
      {
        id: 'exp-1',
        revision: 1,
        date: '2026-04-01',
        vendor: 'Cloudflare',
        category: 'Software & Hosting',
        description: '',
        amountCents: 20000,
        taxCents: 0,
        currency: 'USD',
        clientId: null,
        projectId: null,
        billable: false,
        invoiceId: null,
        mileage: null,
        receiptRef: '',
      },
      {
        id: 'exp-2',
        revision: 1,
        date: '2026-05-01',
        vendor: 'Onsite visit',
        category: 'Mileage',
        description: '',
        amountCents: 8700,
        taxCents: 0,
        currency: 'USD',
        clientId: null,
        projectId: null,
        billable: false,
        invoiceId: null,
        mileage: { distanceHundredths: 12000, unit: 'mi' as const, rateMills: 725 },
        receiptRef: '',
      },
    ],
  }

  const single = buildBusinessReport('profit-and-loss', ws, today, {
    from: '2026-01-01',
    to: '2026-12-31',
    clientId: '',
    currency: 'USD',
  })
  const r1 = await render(single)
  for (const needle of [
    'Profit & Loss',
    'Cash basis · amounts including tax',
    'Collected invoice payments',
    'Software & Hosting',
    'Mileage *',
    'Net profit',
    '$713.00',
    '* Calculated from logged distance and rate, not a cash receipt.',
  ]) {
    assert(r1.text.includes(needle), needle)
  }

  const compared = buildBusinessReport('profit-and-loss', ws, today, {
    from: '2026-01-01',
    to: '2026-12-31',
    clientId: '',
    currency: 'USD',
    compare: 'prior',
  })
  const r2 = await render(compared)
  for (const needle of ['Current', 'Prior period', 'Change', 'Change %', '+$200.00', '+25.0%', '-$87.00']) {
    assert(r2.text.includes(needle), needle)
  }
})

test('Expense Details PDF wraps and caps long descriptions, repeats headers, and supports non-Latin vendors', async () => {
  const longDesc = 'Detailed receipt breakdown '.repeat(40) + 'TAIL_BEYOND_CAP'
  const expenses = [
    {
      id: 'exp-intl',
      revision: 1,
      date: '2026-11-10',
      vendor: 'Ångström 東京 Сервис Αθήνα',
      category: 'Travel',
      description: longDesc,
      amountCents: 14500,
      taxCents: 1500,
      currency: 'USD',
      clientId: client.id,
      projectId: project.id,
      billable: true,
      invoiceId: null,
      mileage: null,
      receiptRef: '',
    },
    ...Array.from({ length: 45 }, (_, i) => ({
      id: `exp-row-${i}`,
      revision: 1,
      date: '2026-11-01',
      vendor: `Vendor ${i + 1}`,
      category: 'Software & Hosting',
      description: 'Monthly seat',
      amountCents: 1000,
      taxCents: 0,
      currency: 'USD',
      clientId: null,
      projectId: null,
      billable: false,
      invoiceId: null,
      mileage: null,
      receiptRef: '',
    })),
  ]
  const report = buildBusinessReport(
    'expense-details',
    {
      clients: [client],
      projects: [project],
      services: [service],
      entries: [],
      expenses,
      timer: null,
      invoices: [],
      estimates: [],
      recurringSchedules: [],
      emailDeliveries: [],
      capabilities: { emailConfigured: false, envEmailFrom: '', emailHealth: {} },
      revision: 1,
      billing: { ...billing, businessName: 'Northwind' },
    },
    today,
    { from: '', to: '', clientId: '', currency: 'USD' },
  )
  const { text, pages, content, resources } = await render(report)
  assert(pages >= 2, 'expected multi-page Expense Details PDF')
  assert.match(resources, /NotoSans/)
  assert.match(text, /Ångström/)
  assert.match(text, /Сервис/)
  assert.match(text, /Αθήνα/)
  assert.match(content, /<67714EAC> Tj/i, 'expected CJK hex run for 東京')
  assert(!text.includes('TAIL_BEYOND_CAP'), 'expected long PDF description to be capped with ellipsis')
  assert(text.includes('…'), 'expected ellipsis on capped PDF cell')
  assert.equal(
    text.match(/Date Vendor Category Client Description Status Invoice # Tax Amount/g)?.length,
    pages,
  )
})

test('Expense Details PDF handles long unspaced CJK with fullwidth forms and keeps wide money single-line (P2-S3/S4)', async () => {
  const cjkLong = '東京都渋谷区（株）明細項目'.repeat(40) + '末尾切捨'
  const report = buildBusinessReport(
    'expense-details',
    {
      clients: [client],
      projects: [project],
      services: [service],
      entries: [],
      expenses: [
        {
          id: 'exp-cjk',
          revision: 1,
          date: '2026-11-10',
          vendor: '（株）東京デザイン',
          category: 'Travel',
          description: cjkLong,
          amountCents: 1234567,
          taxCents: 123456,
          currency: 'CAD',
          clientId: null,
          projectId: null,
          billable: false,
          invoiceId: null,
          mileage: null,
          receiptRef: '',
        },
      ],
      timer: null,
      invoices: [],
      estimates: [],
      recurringSchedules: [],
      emailDeliveries: [],
      capabilities: { emailConfigured: false, envEmailFrom: '', emailHealth: {} },
      revision: 1,
      billing: { ...billing, businessName: 'Northwind' },
    },
    today,
    { from: '', to: '', clientId: '', currency: 'CAD' },
  )
  const { text, content } = await render(report)
  // Fullwidth （株） (FF08 682A FF09) uses the Japanese CID font cleanly.
  assert.match(content, /<FF08682AFF09/i, 'expected fullwidth （株） encoded in Japanese CID run')
  assert(text.includes('…'), 'expected ellipsis after code-point cap on long CJK description')
  // C-S2: Assert each wide currency value appears unsplit in summary card, table row, AND totals row (>= 3 occurrences).
  assert.equal(
    (text.match(/CA\$12,345\.67/g) ?? []).length,
    3,
    'expected wide CAD amount unsplit in card, row, and footer',
  )
  assert.equal(
    (text.match(/CA\$1,234\.56/g) ?? []).length,
    3,
    'expected wide CAD tax unsplit in card, row, and footer',
  )
})
