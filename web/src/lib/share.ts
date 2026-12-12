// A migration can be shared as a link: the SQL is compressed into the URL's
// hash, which browsers never send to a server.

const PREFIX = '#sql='
export const MAX_SHARE = 24_000

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream)
  return new Uint8Array(await new Response(out).arrayBuffer())
}

function toBase64Url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(text: string): Uint8Array {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(s, (c) => c.charCodeAt(0))
}

export async function encodeShare(sql: string): Promise<string> {
  const packed = await pipe(new TextEncoder().encode(sql), new CompressionStream('deflate-raw'))
  return PREFIX + toBase64Url(packed)
}

export async function decodeShare(hash: string): Promise<string | null> {
  if (!hash.startsWith(PREFIX)) return null
  try {
    const raw = await pipe(fromBase64Url(hash.slice(PREFIX.length)), new DecompressionStream('deflate-raw'))
    const sql = new TextDecoder().decode(raw)
    return sql.length <= 512 * 1024 ? sql : null
  } catch {
    return null
  }
}
