import test from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, PDFPage } from 'pdf-lib'
import { invoicePdf } from '../src/lib/download'
import { buildInitialDesign } from '../src/lib/invoice'
import type { Invoice, PublicInvoice } from '../src/lib/types'
import { billing, client, line } from './fixtures'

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
}

async function render(invoice: Invoice | PublicInvoice) {
  // The subset font encodes glyph indices, so inspect the strings at the draw boundary.
  const drawn: string[] = []
  const original = PDFPage.prototype.drawText
  PDFPage.prototype.drawText = function (text, options) {
    drawn.push(text)
    return original.call(this, text, options)
  }
  try {
    const bytes = await invoicePdf(invoice)
    const doc = await PDFDocument.load(bytes, { updateMetadata: false })
    const text = drawn.join('\n')
    assert.doesNotMatch(
      [doc.getTitle(), doc.getProducer(), doc.getCreator(), text].join(' '),
      /WaveBook|private/i,
    )
    return { text, pages: doc.getPageCount() }
  } finally {
    PDFPage.prototype.drawText = original
  }
}

test('internal invoice prints client-facing fields and labels with no branding or private notes', async () => {
  const invoice: Invoice = {
    ...shared,
    design: { ...design, totalLabel: 'Balance', notes: 'Much appreciated', footer: 'Northwind LLC' },
    id: 'private',
    revision: 1,
    clientId: 'private',
    entryIds: ['private'],
    paymentNote: 'private',
    activeLink: true,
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
