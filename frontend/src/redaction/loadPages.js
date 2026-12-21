/**
 * Turns the file a student picks into page images shown in the browser (User Story 5.2.1,
 * task AB#553). Nothing is uploaded: PDFs are drawn with pdf.js on this machine.
 *
 * Each page is { url, width, height }. A PDF page's url is a PNG drawn from the page, so the
 * marking screen never shows (or keeps) the PDF's text layer.
 */
import { t } from '../i18n'

export const ACCEPTED_TYPES = ['application/pdf', 'image/png', 'image/jpeg']
export const MAX_FILE_BYTES = 20 * 1024 * 1024
/** Pages are drawn at most this wide: sharp enough for handwriting, small enough for memory. */
const MAX_PAGE_WIDTH = 1600

/** A file that cannot be used; the message is for the student, in the app's language (Bug AB#626). */
export class FileNotSupportedError extends Error {
  constructor(message) {
    super(t(message))
  }
}

export function checkFile(file) {
  if (!ACCEPTED_TYPES.includes(file.type)) {
    throw new FileNotSupportedError('Choose a PDF, PNG or JPG file.')
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new FileNotSupportedError('The file is larger than 20 MB.')
  }
}

function imageSize(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight })
    img.onerror = () => reject(new FileNotSupportedError('This image could not be opened.'))
    img.src = url
  })
}

async function loadImage(file) {
  const url = URL.createObjectURL(file)
  try {
    return [{ url, ...(await imageSize(url)) }]
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  }
}

async function loadPdf(file) {
  // Loaded only when a PDF is picked, so the dashboard itself stays small.
  const pdfjs = await import('pdfjs-dist')
  const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
  let doc
  try {
    doc = await task.promise
  } catch {
    task.destroy()
    throw new FileNotSupportedError('This PDF could not be opened. It may be damaged or password protected.')
  }
  try {
    const pages = []
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const base = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: Math.min(2, MAX_PAGE_WIDTH / base.width) })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      await page.render({ canvas, viewport }).promise
      pages.push({ url: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height })
      page.cleanup()
    }
    return pages
  } finally {
    task.destroy() // frees the worker and the PDF's memory
  }
}

export async function loadPages(file) {
  checkFile(file)
  return file.type === 'application/pdf' ? loadPdf(file) : loadImage(file)
}

/** Frees the memory of pages made by loadImage (data: URLs need nothing). */
export function releasePages(pages) {
  for (const p of pages) if (p.url.startsWith('blob:')) URL.revokeObjectURL(p.url)
}
