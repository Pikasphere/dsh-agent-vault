// Split a concatenated-zstd buffer (DSH session files append one frame per record) into frames.
// Node's zstdDecompressSync only decodes the first frame, so we walk the frame/block headers.

import { zstdDecompressSync } from 'node:zlib'

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

/**
 * Generic ceiling for one file's decompressed output: 32 MB stops the ~1 GB a
 * three-frame zstd bomb produced in the V4 review, while staying far above a
 * normal session. The transcript reader raises it to 48 MB because the largest
 * real session in this vault decompresses to 41.1 MB; both values are options.
 */
export const DEFAULT_MAX_OUTPUT = 32 * 1024 * 1024
/** A pathological file can hold a frame per byte; stop long before that. */
export const DEFAULT_MAX_FRAMES = 200_000

export function frameEnd(buf, start) {
  if (start + 4 > buf.length) return -1
  if (!buf.subarray(start, start + 4).equals(MAGIC)) return -1
  let at = start + 4
  if (at >= buf.length) return -1
  const fhd = buf[at]
  at += 1
  const fcsFlag = fhd >> 6
  const singleSegment = (fhd >> 5) & 1
  const checksum = (fhd >> 2) & 1
  const dictFlag = fhd & 3
  if (!singleSegment) {
    at += 1 // window descriptor
  }
  at += dictFlag === 1 ? 1 : dictFlag === 2 ? 2 : dictFlag === 3 ? 4 : 0
  // Frame_Content_Size: flag 0 = absent, except that single-segment frames always carry 1 byte.
  at += fcsFlag === 0 ? (singleSegment ? 1 : 0) : fcsFlag === 1 ? 2 : fcsFlag === 2 ? 4 : 8
  for (;;) {
    if (at + 3 > buf.length) return -1
    const header = buf[at] | (buf[at + 1] << 8) | (buf[at + 2] << 16)
    const last = header & 1
    const type = (header >> 1) & 3
    const size = header >>> 3
    at += 3
    if (type === 1) at += 1
    else if (type === 2) at += size
    else if (type === 0) at += size
    else return -1
    if (last) break
  }
  if (checksum) at += 4
  return at > buf.length ? -1 : at
}

function isSizeLimitError(error) {
  return error?.code === 'ERR_BUFFER_TOO_LARGE' || error?.code === 'ERR_OUT_OF_RANGE'
    || /maxOutputLength|buffer larger|larger than/i.test(String(error?.message ?? ''))
}

function resolveArgs(decompress, options) {
  // Two supported shapes keep the old `(buf, fn)` contract while allowing the
  // simpler `(buf, { maxOutputLength })` the review/CLI tests use.
  if (typeof decompress === 'function') return { decompress, options: options ?? {} }
  if (decompress !== null && typeof decompress === 'object') return { decompress: null, options: decompress }
  return { decompress: null, options: options ?? {} }
}

/**
 * Walk every frame, decompressing until `maxOutputLength` bytes are produced or
 * a frame cannot be decoded. The result carries what was dropped instead of
 * hiding it: `truncated` + `reason` (`max-output` / `trailing-garbage` /
 * `bad-frame` / `decompress-error` / `too-many-frames`) + how many source bytes
 * were left (`tail`). Nothing here throws on a damaged file; the caller decides
 * whether a truncated read is useful.
 *
 * `decompress(frameBuffer, remainingOutputLimit)` must honour the limit — the
 * transcript reader passes `zstdDecompressSync(buf,{maxOutputLength})` so a
 * single frame cannot allocate past the ceiling before we see it.
 */
export function readFrameParts(buf, decompress, options = {}) {
  const args = resolveArgs(decompress, options)
  const run = args.decompress ?? ((chunk, max) => zstdDecompressSync(chunk, { maxOutputLength: max }))
  options = args.options
  const maxOutput = Number(options.maxOutputLength)
  const limit = Number.isFinite(maxOutput) && maxOutput > 0 ? Math.floor(maxOutput) : DEFAULT_MAX_OUTPUT
  const maxFrames = Number.isFinite(Number(options.maxFrames)) && Number(options.maxFrames) > 0
    ? Math.floor(Number(options.maxFrames))
    : DEFAULT_MAX_FRAMES
  const parts = []
  let at = 0
  let frames = 0
  let bytes = 0
  let truncated = false
  let reason = ''
  while (at < buf.length) {
    if (buf.length - at < 4 || !buf.subarray(at, at + 4).equals(MAGIC)) {
      truncated = true
      reason = 'trailing-garbage'
      break
    }
    const end = frameEnd(buf, at)
    if (end < 0 || end <= at) {
      truncated = true
      reason = 'bad-frame'
      break
    }
    const remaining = limit - bytes
    if (remaining <= 0) {
      truncated = true
      reason = 'max-output'
      break
    }
    if (frames >= maxFrames) {
      truncated = true
      reason = 'too-many-frames'
      break
    }
    let chunk
    try {
      chunk = run(buf.subarray(at, end), remaining)
    } catch (error) {
      truncated = true
      reason = isSizeLimitError(error) ? 'max-output' : 'decompress-error'
      break
    }
    if (!Buffer.isBuffer(chunk) || chunk.length === 0) {
      at = end
      continue
    }
    if (chunk.length > remaining) {
      truncated = true
      reason = 'max-output'
      break
    }
    parts.push(chunk)
    bytes += chunk.length
    frames += 1
    at = end
  }
  return {
    parts,
    output: Buffer.concat(parts),
    frames,
    bytes,
    truncated,
    reason,
    tail: truncated ? buf.length - at : 0,
    droppedFrom: truncated ? at : -1,
    maxOutputLength: limit,
  }
}

/**
 * Decompress every frame in `buf` to one Buffer (records concatenated in order).
 * Backwards compatible with the original `(buf, decompress)` call: the result
 * is still a Buffer, and truncation details are available through
 * `readFrameParts` or the extra `detail` property on the returned buffer.
 */
export function decompressFrames(buf, decompress, options = {}) {
  const detail = readFrameParts(buf, decompress, options)
  const output = detail.output
  // Non-enumerable so string conversion/serialisation of the buffer is unchanged;
  // callers that need the flags use `readFrameParts` directly.
  Object.defineProperty(output, 'detail', { value: detail, enumerable: false })
  return output
}
