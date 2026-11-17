/**
 * Server-side video metadata extraction for SPOTLIGHT campaign uploads.
 *
 * Spotlight videos must be MP4 (H.264 family). The duration is parsed from
 * the MP4 `moov/mvhd` box so the declared duration can never be spoofed by a
 * modified client — the same philosophy as the magic-byte sniffing in
 * /api/upload. WEBM/AVI/MOV etc. are refused outright (unsupported format).
 */

export type Mp4Meta = { durationMs: number; timescale: number }

/**
 * Walk the top-level MP4 box list, find `moov`, then its `mvhd` child, and
 * decode duration/timescale. Works with `moov` anywhere in the file (start
 * or end — no faststart assumption). Bounded work: stops at the first moov.
 */
export function parseMp4DurationMs(buf: Uint8Array): Mp4Meta | null {
  try {
    if (buf.length < 12) return null
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    const typeAt = (off: number): string =>
      String.fromCharCode(buf[off], buf[off + 1], buf[off + 2], buf[off + 3])

    // Iterate top-level boxes: [size:u32 BE][type:4][payload…]. size 1 →
    // 64-bit largesize follows; size 0 → box extends to EOF.
    let off = 0
    while (off + 8 <= buf.length) {
      let size = view.getUint32(off)
      const type = typeAt(off + 4)
      let header = 8
      if (size === 1) {
        if (off + 16 > buf.length) return null
        const hi = view.getUint32(off + 8)
        const lo = view.getUint32(off + 12)
        size = hi * 2 ** 32 + lo
        header = 16
      } else if (size === 0) {
        size = buf.length - off
      }
      if (size < header) return null
      if (type === 'moov') {
        return parseMvhd(buf, off + header, off + size)
      }
      off += size
    }
    return null
  } catch {
    return null
  }
}

function parseMvhd(buf: Uint8Array, start: number, end: number): Mp4Meta | null {
  // Scan the children of moov for mvhd (version 0 or 1).
  let off = start
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  while (off + 8 <= end) {
    let size = view.getUint32(off)
    const type = String.fromCharCode(buf[off + 4], buf[off + 5], buf[off + 6], buf[off + 7])
    let header = 8
    if (size === 1) {
      if (off + 16 > end) return null
      const hi = view.getUint32(off + 8)
      const lo = view.getUint32(off + 12)
      size = hi * 2 ** 32 + lo
      header = 16
    } else if (size === 0) {
      size = end - off
    }
    if (size < header || off + size > end) return null
    if (type === 'mvhd') {
      const body = off + header
      if (body >= buf.length) return null
      const version = buf[body]
      if (version === 1) {
        if (body + 28 > buf.length) return null
        const timescale = view.getUint32(body + 20)
        const hi = view.getUint32(body + 24)
        const lo = view.getUint32(body + 28)
        const duration = hi * 2 ** 32 + lo
        return finish(timescale, duration)
      }
      // version 0 (and any unknown version — layout matches for v0)
      if (body + 20 > buf.length) return null
      const timescale = view.getUint32(body + 12)
      const duration = view.getUint32(body + 16)
      return finish(timescale, duration)
    }
    off += size
  }
  return null

  function finish(timescale: number, duration: number): Mp4Meta | null {
    if (!timescale || duration === undefined) return null
    return { timescale, durationMs: Math.round((duration / timescale) * 1000) }
  }
}
