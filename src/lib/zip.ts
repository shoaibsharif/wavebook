// Zero-dependency STORE (method 0) ZIP archive writer (PKWARE APPNOTE 6.3.x).
// PDFs from pdf-lib are already Flate-compressed internally, so STORE avoids CPU overhead and deps.

export type ZipEntry = {
  name: string
  data: Uint8Array
  modifiedAt?: Date
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function dosDateTime(date: Date): { time: number; dosDate: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()))
  const month = date.getMonth() + 1
  const day = date.getDate()
  const hours = date.getHours()
  const minutes = date.getMinutes()
  const seconds = Math.floor(date.getSeconds() / 2)
  return {
    time: (hours << 11) | (minutes << 5) | seconds,
    dosDate: ((year - 1980) << 9) | (month << 5) | day,
  }
}

const WINDOWS_RESERVED = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i

export function sanitizeFilenameSegment(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/[/\\:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
}

export function safePdfFilename(
  parts: (string | undefined)[],
  usedLower: Set<string>,
  fallbackPrefix = 'invoice',
): string {
  const joined = parts
    .map((p) => (p ? sanitizeFilenameSegment(p) : ''))
    .filter(Boolean)
    .join('-')
    .normalize('NFC')
  const cleaned = Array.from(joined)
    .slice(0, 80)
    .join('')
    .replace(/^[.-]+|[.-]+$/g, '')
  let stem = cleaned || fallbackPrefix
  if (WINDOWS_RESERVED.test(stem)) stem = `${fallbackPrefix}-${stem}`
  let candidate = `${stem}.pdf`
  let suffix = 2
  while (usedLower.has(candidate.toLowerCase())) {
    candidate = `${stem}-${suffix}.pdf`
    suffix++
  }
  usedLower.add(candidate.toLowerCase())
  return candidate
}

const UTF8_FLAG = 0x0800
const MAX_ZIP32_SIZE = 0xffffffff
const MAX_ZIP32_ENTRIES = 0xffff

export function createZip(entries: ZipEntry[]): Uint8Array {
  if (entries.length >= MAX_ZIP32_ENTRIES) {
    throw new Error('Too many files for a single ZIP archive.')
  }
  const encoder = new TextEncoder()
  const prepared = entries.map((entry) => {
    const cleanName = entry.name.replaceAll('\\', '/').replace(/^\/+/, '')
    if (!cleanName || cleanName.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
      throw new Error(`Invalid ZIP entry name: ${entry.name}`)
    }
    const nameBytes = encoder.encode(cleanName)
    const crc = crc32(entry.data)
    const { time, dosDate } = dosDateTime(entry.modifiedAt ?? new Date())
    return { nameBytes, data: entry.data, crc, time, dosDate, offset: 0 }
  })

  let offset = 0
  let centralSize = 0
  for (const item of prepared) {
    item.offset = offset
    offset += 30 + item.nameBytes.length + item.data.length
    centralSize += 46 + item.nameBytes.length
  }
  const totalSize = offset + centralSize + 22
  if (totalSize >= MAX_ZIP32_SIZE) {
    throw new Error('ZIP archive exceeds 4 GiB limit.')
  }

  const output = new Uint8Array(totalSize)
  const view = new DataView(output.buffer)
  let pos = 0

  for (const item of prepared) {
    view.setUint32(pos, 0x04034b50, true) // Local file header signature
    view.setUint16(pos + 4, 20, true) // Version needed (2.0)
    view.setUint16(pos + 6, UTF8_FLAG, true) // General purpose bit flag (UTF-8)
    view.setUint16(pos + 8, 0, true) // Compression method (0 = STORE)
    view.setUint16(pos + 10, item.time, true)
    view.setUint16(pos + 12, item.dosDate, true)
    view.setUint32(pos + 14, item.crc, true)
    view.setUint32(pos + 18, item.data.length, true)
    view.setUint32(pos + 22, item.data.length, true)
    view.setUint16(pos + 26, item.nameBytes.length, true)
    view.setUint16(pos + 28, 0, true) // Extra field length
    output.set(item.nameBytes, pos + 30)
    pos += 30 + item.nameBytes.length
    output.set(item.data, pos)
    pos += item.data.length
  }

  const centralStart = pos
  for (const item of prepared) {
    view.setUint32(pos, 0x02014b50, true) // Central file header signature
    view.setUint16(pos + 4, 20, true) // Version made by
    view.setUint16(pos + 6, 20, true) // Version needed
    view.setUint16(pos + 8, UTF8_FLAG, true)
    view.setUint16(pos + 10, 0, true) // STORE
    view.setUint16(pos + 12, item.time, true)
    view.setUint16(pos + 14, item.dosDate, true)
    view.setUint32(pos + 16, item.crc, true)
    view.setUint32(pos + 20, item.data.length, true)
    view.setUint32(pos + 24, item.data.length, true)
    view.setUint16(pos + 28, item.nameBytes.length, true)
    view.setUint16(pos + 30, 0, true) // Extra length
    view.setUint16(pos + 32, 0, true) // Comment length
    view.setUint16(pos + 34, 0, true) // Disk number start
    view.setUint16(pos + 36, 0, true) // Internal attributes
    view.setUint32(pos + 38, 0, true) // External attributes
    view.setUint32(pos + 42, item.offset, true)
    output.set(item.nameBytes, pos + 46)
    pos += 46 + item.nameBytes.length
  }

  // End of central directory record
  view.setUint32(pos, 0x06054b50, true)
  view.setUint16(pos + 4, 0, true)
  view.setUint16(pos + 6, 0, true)
  view.setUint16(pos + 8, prepared.length, true)
  view.setUint16(pos + 10, prepared.length, true)
  view.setUint32(pos + 12, centralSize, true)
  view.setUint32(pos + 16, centralStart, true)
  view.setUint16(pos + 20, 0, true)

  return output
}
