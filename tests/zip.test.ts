import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, createZip, safePdfFilename } from '../src/lib/zip'

function parseZip(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const decoder = new TextDecoder()
  // Locate End of Central Directory (no comment in our writer).
  const eocd = bytes.length - 22
  assert.equal(view.getUint32(eocd, true), 0x06054b50)
  const count = view.getUint16(eocd + 10, true)
  const cdSize = view.getUint32(eocd + 12, true)
  const cdOffset = view.getUint32(eocd + 16, true)
  assert.equal(cdOffset + cdSize, eocd)

  const files: { name: string; data: Uint8Array; crc: number; flags: number; method: number }[] = []
  let pos = cdOffset
  for (let i = 0; i < count; i++) {
    assert.equal(view.getUint32(pos, true), 0x02014b50)
    const flags = view.getUint16(pos + 8, true)
    const method = view.getUint16(pos + 10, true)
    const crc = view.getUint32(pos + 16, true)
    const compSize = view.getUint32(pos + 20, true)
    const uncompSize = view.getUint32(pos + 24, true)
    const nameLen = view.getUint16(pos + 28, true)
    const localOffset = view.getUint32(pos + 42, true)
    assert.equal(compSize, uncompSize)
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen))
    pos += 46 + nameLen

    assert.equal(view.getUint32(localOffset, true), 0x04034b50)
    const localNameLen = view.getUint16(localOffset + 26, true)
    const localExtraLen = view.getUint16(localOffset + 28, true)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const data = bytes.subarray(dataStart, dataStart + compSize)
    assert.equal(crc32(data), crc)
    files.push({ name, data, crc, flags, method })
  }
  assert.equal(pos, eocd)
  return files
}

test('crc32 matches standard IEEE 802.3 check vector as unsigned uint32', () => {
  const vec = new TextEncoder().encode('123456789')
  assert.equal(crc32(vec), 0xcbf43926)
  assert(crc32(vec) > 0)
  assert.equal(crc32(new Uint8Array(0)), 0)
})

test('createZip writes valid UTF-8 STORE archives verified structurally and by unzip -t', () => {
  const alpha = new TextEncoder().encode('%PDF-1.7\nhello world\n')
  const beta = new TextEncoder().encode('%PDF-1.7\nRésumé café 日本語\n')
  const archive = createZip([
    { name: 'INV-0001-Acme-Co.pdf', data: alpha, modifiedAt: new Date('2026-12-24T15:30:00Z') },
    { name: 'INV-0002-Ångström-Café.pdf', data: beta, modifiedAt: new Date('2026-12-24T15:30:00Z') },
  ])

  const parsed = parseZip(archive)
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].name, 'INV-0001-Acme-Co.pdf')
  assert.equal(parsed[0].method, 0)
  assert.equal(parsed[0].flags, 0x0800)
  assert.deepEqual(parsed[0].data, alpha)
  assert.equal(parsed[1].name, 'INV-0002-Ångström-Café.pdf')
  assert.deepEqual(parsed[1].data, beta)

  // Verify with real `unzip -t` if installed in the environment (S13).
  const dir = mkdtempSync(join(tmpdir(), 'wavebook-zip-test-'))
  try {
    const zipPath = join(dir, 'invoices.zip')
    writeFileSync(zipPath, archive)
    try {
      const out = execFileSync('unzip', ['-t', zipPath], { encoding: 'utf8' })
      assert.match(out, /No errors detected/)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('safePdfFilename sanitizes paths, prefixes Windows reserved names, normalizes Unicode, and deduplicates case-insensitively', () => {
  const used = new Set<string>()
  assert.equal(safePdfFilename(['INV-0001', 'Kettle & Leaf / Co.'], used), 'INV-0001-Kettle-&-Leaf-Co.pdf')
  assert.equal(safePdfFilename(['inv-0001', 'kettle & leaf / co.'], used), 'inv-0001-kettle-&-leaf-co-2.pdf')
  assert.equal(safePdfFilename(['CON'], used), 'invoice-CON.pdf')
  assert.equal(safePdfFilename(['nul'], used), 'invoice-nul.pdf')
  assert.equal(safePdfFilename(['NUL.1'], used), 'invoice-NUL.1.pdf')
  assert.equal(safePdfFilename(['COM1'], used), 'invoice-COM1.pdf')
  assert.equal(safePdfFilename(['lpt9'], used), 'invoice-lpt9.pdf')
  assert.equal(safePdfFilename(['INV\u00001'], used), 'INV-1.pdf')
  assert.equal(safePdfFilename(['../../etc/passwd'], used), 'etc-passwd.pdf')
  assert.equal(safePdfFilename(['   ', '///'], used), 'invoice.pdf')
  assert.equal(safePdfFilename(['   ', '///'], used), 'invoice-2.pdf')

  // NFC/NFD normalization deduplicates identically-spelled Unicode filenames (P2-S3, P4-S15).
  assert.equal(safePdfFilename(['Cafe\u0301'], used), 'Café.pdf')
  assert.equal(safePdfFilename(['Café'], used), 'Café-2.pdf')

  // Code-point truncation never splits UTF-16 surrogate pairs on emoji (P2-S3, P4-S15).
  const emojiName = safePdfFilename(['😀'.repeat(90)], used)
  assert.equal(emojiName, '😀'.repeat(80) + '.pdf')
  assert.equal(Array.from(emojiName.slice(0, -4)).length, 80)
})

test('createZip rejects path traversal and malformed entry names', () => {
  const payload = new Uint8Array([1, 2, 3])
  for (const badName of ['../evil.pdf', '\\..\\evil.pdf', 'sub/../evil.pdf', 'sub/./a.pdf', '', '///']) {
    assert.throws(() => createZip([{ name: badName, data: payload }]), /Invalid ZIP entry name/)
  }
})
