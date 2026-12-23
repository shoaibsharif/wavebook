// Bundled Noto Sans (SIL OFL 1.1, see public/fonts/OFL.txt). Loaded same-origin in the
// browser and from disk under Node, so nothing is fetched from a third party at runtime.
export type FontBytes = { regular: Uint8Array; bold: Uint8Array }

const files = { regular: 'NotoSans-Regular.ttf', bold: 'NotoSans-Bold.ttf' } as const
let cache: Promise<FontBytes> | undefined

async function read(name: string): Promise<Uint8Array> {
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    const base = ((import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/').replace(/\/?$/, '/')
    const res = await fetch(`${base}fonts/${name}`)
    if (!res.ok) throw new Error(`Could not load font ${name} (${res.status})`)
    return new Uint8Array(await res.arrayBuffer())
  }
  const spec = 'node:fs/promises'
  const fs = (await import(/* @vite-ignore */ spec)) as { readFile(p: URL): Promise<Uint8Array> }
  return new Uint8Array(await fs.readFile(new URL('../../../public/fonts/' + name, import.meta.url)))
}

export function loadFonts(): Promise<FontBytes> {
  cache ??= Promise.all([read(files.regular), read(files.bold)])
    .then(([regular, bold]) => ({ regular, bold }))
    .catch((error) => {
      cache = undefined
      throw error
    })
  return cache
}
