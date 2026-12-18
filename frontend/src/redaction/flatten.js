/**
 * User Story 5.2.2 (AB#557): flatten the marked pages before anything can be sent.
 *
 * After the student marks what to hide (5.2.1), each page becomes one plain PNG image:
 * - the marked areas are burned into the pixels as opaque black, rounded outward to whole
 *   pixels so no original pixel survives at a mark's edge (task AB#558, AB#561);
 * - the PNG keeps only the chunks a picture needs: no text, EXIF, time, ICC profile or bytes
 *   after the end, so nothing hidden travels with it (task AB#559). The same rules are
 *   enforced again by the AI Gateway (5.2.4, backend/app/content_guard.py);
 * - the file name is a neutral page-01.png, page-02.png, ... (task AB#560).
 *
 * A PDF never reaches this step as a PDF: loadPages already drew every page to an image, so
 * there is no text layer to remove. Everything runs in the browser; nothing is uploaded here.
 */
import { t } from '../i18n'

/** The AI Gateway's limits (content_guard.py): at most 20 pages, 10 MB each. */
export const MAX_PAGES = 20
export const MAX_PAGE_BYTES = 10 * 1024 * 1024
/** A page is never scaled below this width to fit the size limit: below it, text is unreadable. */
export const MIN_PAGE_WIDTH = 600

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
/**
 * The only PNG chunks a flattened page keeps: the image itself and how to show its colours.
 * Everything else (tEXt, zTXt, iTXt, eXIf, tIME, iCCP, ...) can carry text and is dropped.
 */
export const KEPT_PNG_CHUNKS = ['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'sRGB', 'gAMA', 'cHRM', 'pHYs']

/** The pages could not be prepared; the message is for the student, in the app's language (Bug AB#626). */
export class FlattenError extends Error {
  constructor(message) {
    super(t(message))
  }
}

/** page-01.png, page-02.png, ...: the original file name never leaves the browser. */
export function neutralName(index) {
  return `page-${String(index + 1).padStart(2, '0')}.png`
}

/**
 * A mark (fractions of the page, 0..1) as whole pixels on a width x height image. The edges are
 * rounded outward (floor / ceil), so a pixel that a mark only partly covers is blacked out too.
 */
export function markToPixels(mark, width, height) {
  const clamp = (n, max) => Math.min(max, Math.max(0, n))
  return {
    left: clamp(Math.floor(mark.x * width), width),
    top: clamp(Math.floor(mark.y * height), height),
    right: clamp(Math.ceil((mark.x + mark.w) * width), width),
    bottom: clamp(Math.ceil((mark.y + mark.h) * height), height),
  }
}

/**
 * Overwrites every pixel under the marks with opaque black, in place. `image` is an ImageData
 * (or anything with width, height and an RGBA `data` array). Writing the pixels directly, rather
 * than drawing a rectangle, leaves no anti-aliased edge that blends in the original.
 */
export function burnMarks(image, marks) {
  const { width, height, data } = image
  for (const mark of marks) {
    const { left, top, right, bottom } = markToPixels(mark, width, height)
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const i = (y * width + x) * 4
        data[i] = 0
        data[i + 1] = 0
        data[i + 2] = 0
        data[i + 3] = 255
      }
    }
  }
  return image
}

function chunkType(bytes, offset) {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3])
}

/** The chunk types of a PNG, in order (for checks and tests). Throws if it is not a valid PNG. */
export function pngChunkTypes(bytes) {
  return readChunks(bytes).map((c) => c.type)
}

function readChunks(bytes) {
  if (bytes.length < 8 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) {
    throw new FlattenError('The page could not be converted to an image.')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunks = []
  let offset = 8
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset)
    const type = chunkType(bytes, offset + 4)
    const end = offset + 12 + length // length, type, data, CRC
    if (end > bytes.length) break
    chunks.push({ type, start: offset, end })
    offset = end
    if (type === 'IEND') return chunks // anything after IEND is ignored, and so dropped
  }
  throw new FlattenError('The page image is damaged.')
}

/**
 * The PNG with only KEPT_PNG_CHUNKS, ending right after IEND. Chunks are copied byte for byte
 * (with their CRC), so the image itself is unchanged.
 */
export function stripPngMetadata(bytes) {
  const kept = readChunks(bytes).filter((c) => KEPT_PNG_CHUNKS.includes(c.type))
  const size = 8 + kept.reduce((n, c) => n + (c.end - c.start), 0)
  const out = new Uint8Array(size)
  out.set(PNG_SIGNATURE, 0)
  let offset = 8
  for (const c of kept) {
    out.set(bytes.subarray(c.start, c.end), offset)
    offset += c.end - c.start
  }
  return out
}

// --- Browser parts. Passed in as `deps`, so the tests can run them without a real canvas. ---

function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new FlattenError('A page could not be read. Choose the file again.'))
    img.src = url
  })
}

function createCanvas(width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

function canvasToPng(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new FlattenError('The page could not be converted to an image.'))), 'image/png')
  })
}

const browserDeps = {
  loadImage: loadImageElement,
  createCanvas,
  toPng: canvasToPng,
  createUrl: (blob) => URL.createObjectURL(blob),
}

/**
 * One marked page -> { name, type, blob, url, width, height }. The marks are burned in and not
 * returned. If the PNG is larger than MAX_PAGE_BYTES the page is drawn smaller until it fits.
 */
export async function flattenPage(page, index, deps = browserDeps) {
  const image = await deps.loadImage(page.url)
  let scale = 1
  for (;;) {
    const width = Math.max(1, Math.round(page.width * scale))
    const height = Math.max(1, Math.round(page.height * scale))
    const canvas = deps.createCanvas(width, height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(image, 0, 0, width, height)
    const pixels = ctx.getImageData(0, 0, width, height)
    burnMarks(pixels, page.marks ?? [])
    ctx.putImageData(pixels, 0, 0)

    const png = await deps.toPng(canvas)
    const bytes = stripPngMetadata(new Uint8Array(await png.arrayBuffer()))
    if (bytes.length <= MAX_PAGE_BYTES) {
      const blob = new Blob([bytes], { type: 'image/png' })
      return { name: neutralName(index), type: 'image/png', blob, url: deps.createUrl(blob), width, height }
    }
    // Too large: shrink by the square root of the overshoot (the size follows the area), a bit more.
    const next = scale * Math.sqrt(MAX_PAGE_BYTES / bytes.length) * 0.9
    if (page.width * next < MIN_PAGE_WIDTH) {
      throw new FlattenError(t('Page {n} is too large to send, even when made smaller.', { n: index + 1 }))
    }
    scale = next
  }
}

/** All marked pages, one after the other (one canvas in memory at a time). */
export async function flattenPages(pages, deps = browserDeps) {
  if (pages.length === 0) throw new FlattenError('There are no pages to send.')
  if (pages.length > MAX_PAGES) {
    throw new FlattenError(t('At most {max} pages can be sent to the AI. This file has {n}.', { max: MAX_PAGES, n: pages.length }))
  }
  const flattened = []
  try {
    for (let i = 0; i < pages.length; i++) flattened.push(await flattenPage(pages[i], i, deps))
  } catch (err) {
    releaseFlattened(flattened)
    throw err instanceof FlattenError ? err : new FlattenError('The pages could not be prepared. Try again.')
  }
  return flattened
}

/** Frees the preview URLs of flattened pages. */
export function releaseFlattened(pages) {
  for (const p of pages) if (p.url?.startsWith('blob:')) URL.revokeObjectURL(p.url)
}
