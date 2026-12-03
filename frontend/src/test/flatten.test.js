// User Story 5.2.2 (AB#557): flattening the marked pages (tasks AB#558-561).
import { describe, expect, it, vi } from 'vitest'
import {
  FlattenError,
  KEPT_PNG_CHUNKS,
  MAX_PAGE_BYTES,
  MAX_PAGES,
  burnMarks,
  flattenPage,
  flattenPages,
  markToPixels,
  neutralName,
  pngChunkTypes,
  stripPngMetadata,
} from '../redaction/flatten'

// --- Helpers: a fake page image and real PNG bytes ---

/** An RGBA image where every pixel has a different, non-black colour. */
function noisyImage(width, height) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = 1 + (i % 254)
    data[i * 4 + 1] = 1 + ((i * 7) % 254)
    data[i * 4 + 2] = 1 + ((i * 13) % 254)
    data[i * 4 + 3] = 255
  }
  return { width, height, data }
}

const pixel = (img, x, y) => Array.from(img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 4))

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(bytes) {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** A PNG chunk with a correct length and CRC. */
function chunk(type, payload = []) {
  const data = typeof payload === 'string' ? new TextEncoder().encode(payload) : Uint8Array.from(payload)
  const typeBytes = new TextEncoder().encode(type)
  const out = new Uint8Array(12 + data.length)
  new DataView(out.buffer).setUint32(0, data.length)
  out.set(typeBytes, 4)
  out.set(data, 8)
  new DataView(out.buffer).setUint32(8 + data.length, crc32([...typeBytes, ...data]))
  return out
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
function png(...chunks) {
  return Uint8Array.from([...SIGNATURE, ...chunks.flatMap((c) => [...c])])
}
const IHDR = chunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])
const IDAT = chunk('IDAT', [1, 2, 3, 4])
const IEND = chunk('IEND')

// --- Task AB#560: neutral file names ---

describe('neutralName', () => {
  it('numbers the pages and never uses the original name', () => {
    expect(neutralName(0)).toBe('page-01.png')
    expect(neutralName(9)).toBe('page-10.png')
    expect(neutralName(19)).toBe('page-20.png')
  })
})

// --- Tasks AB#558 and AB#561: burning the marks into the pixels ---

describe('markToPixels', () => {
  it('rounds a mark outward to whole pixels, so a partly covered pixel is covered', () => {
    expect(markToPixels({ x: 0.105, y: 0.2, w: 0.3, h: 0.101 }, 100, 100)).toEqual({ left: 10, top: 20, right: 41, bottom: 31 })
  })

  it('keeps marks inside the page', () => {
    expect(markToPixels({ x: -0.1, y: 0.9, w: 0.5, h: 0.5 }, 50, 20)).toEqual({ left: 0, top: 18, right: 20, bottom: 20 })
  })
})

describe('burnMarks (task AB#561: no original pixel survives under a mark)', () => {
  it('turns every pixel under a mark into opaque black and leaves the rest untouched', () => {
    const img = noisyImage(40, 30)
    const original = noisyImage(40, 30)
    const mark = { x: 0.1, y: 0.2, w: 0.333, h: 0.41 } // fractional edges on purpose
    burnMarks(img, [mark])
    const { left, top, right, bottom } = markToPixels(mark, 40, 30)
    for (let y = 0; y < 30; y++) {
      for (let x = 0; x < 40; x++) {
        const inside = x >= left && x < right && y >= top && y < bottom
        if (inside) expect(pixel(img, x, y)).toEqual([0, 0, 0, 255])
        else expect(pixel(img, x, y)).toEqual(pixel(original, x, y))
      }
    }
  })

  it('covers every pixel the mark touches, even partly, at any page size', () => {
    for (const [w, h] of [[7, 5], [101, 33], [800, 1000]]) {
      const img = noisyImage(w, h)
      const mark = { x: 0.123, y: 0.456, w: 0.271, h: 0.199 }
      burnMarks(img, [mark])
      // Every pixel whose area overlaps the mark, however little, is black.
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const overlaps =
            (x + 1) / w > mark.x && x / w < mark.x + mark.w && (y + 1) / h > mark.y && y / h < mark.y + mark.h
          if (overlaps) expect(pixel(img, x, y)).toEqual([0, 0, 0, 255])
        }
      }
    }
  })

  it('handles several marks, overlapping marks and a whole-page mark', () => {
    const img = noisyImage(10, 10)
    burnMarks(img, [{ x: 0, y: 0, w: 0.5, h: 0.5 }, { x: 0.3, y: 0.3, w: 0.5, h: 0.5 }])
    expect(pixel(img, 0, 0)).toEqual([0, 0, 0, 255])
    expect(pixel(img, 7, 7)).toEqual([0, 0, 0, 255])
    expect(pixel(img, 9, 0)).not.toEqual([0, 0, 0, 255])
    burnMarks(img, [{ x: 0, y: 0, w: 1, h: 1 }])
    expect(img.data.every((v, i) => (i % 4 === 3 ? v === 255 : v === 0))).toBe(true)
  })

  it('makes no change when there are no marks', () => {
    const img = noisyImage(5, 5)
    burnMarks(img, [])
    expect(img).toEqual(noisyImage(5, 5))
  })
})

// --- Task AB#559: no metadata ---

describe('stripPngMetadata', () => {
  it('drops every text, EXIF, time and ICC chunk, and keeps the picture byte for byte', () => {
    const dirty = png(
      IHDR,
      chunk('tEXt', 'Author\0Dana Cohen'),
      chunk('iTXt', 'Comment\0\0\0\0\0ID 123456789'),
      chunk('zTXt', 'Title\0\0x'),
      chunk('eXIf', [0x4d, 0x4d, 0, 42]),
      chunk('tIME', [7, 234, 12, 3, 10, 0, 0]),
      chunk('iCCP', 'Dana Phone\0\0x'),
      chunk('sRGB', [0]),
      IDAT,
      IEND
    )
    const clean = stripPngMetadata(dirty)
    expect(pngChunkTypes(clean)).toEqual(['IHDR', 'sRGB', 'IDAT', 'IEND'])
    expect(clean).toEqual(png(IHDR, chunk('sRGB', [0]), IDAT, IEND))
    expect(new TextDecoder().decode(clean)).not.toMatch(/Dana|123456789|Author/)
  })

  it('drops bytes hidden after the end of the image', () => {
    const withTail = Uint8Array.from([...png(IHDR, IDAT, IEND), ...new TextEncoder().encode('secret')])
    expect(stripPngMetadata(withTail)).toEqual(png(IHDR, IDAT, IEND))
  })

  it('drops unknown chunks too: only the allowed list is kept', () => {
    const clean = stripPngMetadata(png(IHDR, chunk('prVt', 'private'), IDAT, IEND))
    expect(pngChunkTypes(clean)).toEqual(['IHDR', 'IDAT', 'IEND'])
    for (const type of pngChunkTypes(clean)) expect(KEPT_PNG_CHUNKS).toContain(type)
  })

  it('refuses something that is not a PNG, or a PNG cut short', () => {
    expect(() => stripPngMetadata(new TextEncoder().encode('%PDF-1.7'))).toThrow(FlattenError)
    expect(() => stripPngMetadata(png(IHDR, IDAT))).toThrow('damaged')
  })
})

// --- flattenPage / flattenPages with a fake canvas ---

/**
 * A fake browser: the "image" is the noisy picture, getImageData returns it scaled to the canvas,
 * putImageData records what was written, and toPng returns `pngFor(width)` as a Blob.
 */
function fakeDeps({ pngFor = () => png(IHDR, chunk('tEXt', 'Software\0Chrome'), IDAT, IEND) } = {}) {
  const written = []
  const canvases = []
  const deps = {
    loadImage: vi.fn(async (url) => ({ url })),
    createCanvas: (width, height) => {
      const ctx = {
        drawImage: vi.fn(),
        getImageData: (x, y, w, h) => noisyImage(w, h),
        putImageData: (img) => written.push(img),
      }
      const canvas = { width, height, getContext: () => ctx }
      canvases.push(canvas)
      return canvas
    },
    toPng: async (canvas) => new Blob([pngFor(canvas.width)], { type: 'image/png' }),
    createUrl: vi.fn((blob) => `blob:flat-${blob.size}`),
  }
  return { deps, written, canvases }
}

const page = (marks = [{ x: 0.1, y: 0.1, w: 0.4, h: 0.2 }]) => ({ url: 'data:image/png;base64,AAA', width: 80, height: 100, marks })

describe('flattenPage', () => {
  it('draws the page, burns its marks into the pixels and returns a clean, neutrally named PNG', async () => {
    const { deps, written } = fakeDeps()
    const result = await flattenPage(page(), 2, deps)
    expect(deps.loadImage).toHaveBeenCalledWith('data:image/png;base64,AAA')
    expect(Object.keys(result).sort()).toEqual(['blob', 'height', 'name', 'type', 'url', 'width'])
    expect(result).toMatchObject({ name: 'page-03.png', type: 'image/png', width: 80, height: 100 })
    // The pixels written back have the mark burned in.
    const [img] = written
    expect(pixel(img, 8, 10)).toEqual([0, 0, 0, 255])
    expect(pixel(img, 79, 99)).not.toEqual([0, 0, 0, 255])
    // The PNG lost the tEXt chunk the encoder added.
    expect(pngChunkTypes(new Uint8Array(await result.blob.arrayBuffer()))).toEqual(['IHDR', 'IDAT', 'IEND'])
  })

  it('a page with no marks is still flattened (re-encoded without metadata)', async () => {
    const { deps } = fakeDeps()
    const result = await flattenPage(page([]), 0, deps)
    expect(pngChunkTypes(new Uint8Array(await result.blob.arrayBuffer()))).toEqual(['IHDR', 'IDAT', 'IEND'])
  })

  it('draws a page that is too large again, smaller, until it fits the 10 MB limit', async () => {
    const big = png(IHDR, chunk('IDAT', new Uint8Array(MAX_PAGE_BYTES)), IEND)
    const { deps, canvases } = fakeDeps({ pngFor: (width) => (width >= 2000 ? big : png(IHDR, IDAT, IEND)) })
    const result = await flattenPage({ ...page(), width: 2400, height: 3000 }, 0, deps)
    expect(canvases.length).toBeGreaterThan(1)
    expect(canvases[0].width).toBe(2400)
    expect(result.width).toBeLessThan(2000)
    expect(result.height / result.width).toBeCloseTo(3000 / 2400, 2)
  })

  it('gives up with a clear message when even a readable minimum size is too large', async () => {
    const big = png(IHDR, chunk('IDAT', new Uint8Array(MAX_PAGE_BYTES)), IEND)
    const { deps } = fakeDeps({ pngFor: () => big })
    await expect(flattenPage({ ...page(), width: 1600, height: 2000 }, 4, deps)).rejects.toThrow(
      'Page 5 is too large to send'
    )
  })
})

describe('flattenPages', () => {
  it('flattens every page in order, with names page-01.png, page-02.png, ...', async () => {
    const { deps } = fakeDeps()
    const result = await flattenPages([page(), page([])], deps)
    expect(result.map((p) => p.name)).toEqual(['page-01.png', 'page-02.png'])
  })

  it(`refuses more than ${MAX_PAGES} pages (the AI Gateway's limit) and an empty file`, async () => {
    const { deps } = fakeDeps()
    await expect(flattenPages(Array.from({ length: MAX_PAGES + 1 }, () => page()), deps)).rejects.toThrow(
      `At most ${MAX_PAGES} pages`
    )
    await expect(flattenPages([], deps)).rejects.toThrow(FlattenError)
  })

  it('turns an unexpected browser error into a FlattenError the screen can show', async () => {
    const { deps } = fakeDeps()
    deps.loadImage = async () => {
      throw new Error('canvas exploded')
    }
    await expect(flattenPages([page()], deps)).rejects.toThrow(FlattenError)
  })
})
