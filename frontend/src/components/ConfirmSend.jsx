import { useState } from 'react'
import PagePreview from './PagePreview'
import { plural, t, useT } from '../i18n'
import '../lazyPages.css'

/**
 * User Story 5.2.3 (AB#562): the student reviews exactly what will be sent, and confirms it.
 *
 * Shared by every screen that sends the student's own content to the AI:
 *   - the marking screen (/redact): the flattened pages (5.2.2) or the text with [hidden] ([הוסתר] in Hebrew);
 *   - the appeal page (5.4.1, 5.4.2): its fields, passed as `children`.
 *
 * `content` is what the marking screen hands on:
 *   { kind: 'file', pages: [{ name, url, width, height, ... }] }   shown as the images themselves
 *   { kind: 'text', text }                                            shown as the text itself
 * What is shown is exactly what is sent: the same image URLs and the same text, never the
 * original file or the marks.
 *
 * Sending needs the responsibility statement ticked (task AB#564). `onConfirm` is called with
 * the confirmation flag (task AB#565) only then; there is no other way to send from here (task
 * AB#566). `onCancel` goes back to marking, where the marks are kept.
 * Mount it with a new `key` for new content, so an earlier tick never carries over.
 *
 * `onRemovePage(page)` (the appeal page, Bug AB#640): a Remove button under each page, so a page that
 * is not needed is taken off right here, where all of them are seen. Not shown for the last page.
 * × on a page removes it at once; a click on the page opens it large (PagePreview), with Remove too.
 */
export const RESPONSIBILITY_STATEMENT =
  'I checked everything above. I am responsible for marking all personal information (names, ID numbers, emails), and anything I did not mark will be sent to the AI as it is.'

export default function ConfirmSend({
  content,
  children,
  sendLabel = 'Send',
  sendingLabel = 'Sending…',
  cancelLabel = 'Back to marking', // the labels come in English and are translated here (Bug AB#626)
  sending = false,
  error = '',
  onConfirm,
  onCancel,
  onRemovePage,
}) {
  useT()
  const [accepted, setAccepted] = useState(false)
  const [preview, setPreview] = useState(null) // the index of the page shown large

  function confirm() {
    if (!accepted || sending) return
    onConfirm?.({ confirmed: true })
  }

  const pages = content?.kind === 'file' ? content.pages : []

  return (
    <section aria-label={t('Review before sending')} className="confirm-send">
      <h2>{t('This is exactly what will be sent')}</h2>

      {pages.length > 0 && (
        <>
          <p className="hint">
            {plural(pages.length, 'One page, as plain images.', '{n} pages, as plain images.')}{' '}
            {t('Check that every marked area is black and that nothing else should be hidden.')}
          </p>
          <ol className="sent-pages">
            {pages.map((page, i) => (
              <li key={page.url}>
                {onRemovePage && pages.length > 1 && (
                  <button
                    type="button"
                    className="remove-page"
                    aria-label={t('Remove page {n}', { n: i + 1 })}
                    title={t('Remove page {n}', { n: i + 1 })}
                    onClick={() => onRemovePage(page)}
                    disabled={sending}
                  >
                    ×
                  </button>
                )}
                <figure>
                  <button type="button" className="page-zoom" onClick={() => setPreview(i)} title={t('Enlarge page {n}', { n: i + 1 })}>
                    <img src={page.url} alt={t('Page {n} of {total}, as it will be sent', { n: i + 1, total: pages.length })} />
                  </button>
                  {/* "Page 1", not the neutral file name (page-01.png) or the size (Bug AB#640). */}
                  <figcaption>{t('Page {n}', { n: i + 1 })}</figcaption>
                </figure>
              </li>
            ))}
          </ol>
          {preview !== null && pages[preview] && (
            <PagePreview
              page={pages[preview]}
              number={preview + 1}
              onRemove={onRemovePage && pages.length > 1 && !sending ? () => { onRemovePage(pages[preview]); setPreview(null) } : undefined}
              onClose={() => setPreview(null)}
            />
          )}
        </>
      )}

      {content?.kind === 'text' && (
        <div dir="auto" className="sent-text" data-testid="sent-text">
          {content.text}
        </div>
      )}

      {children}

      <label className="confirm-box">
        <input
          type="checkbox"
          checked={accepted}
          onChange={(e) => setAccepted(e.target.checked)}
          disabled={sending}
        />
        {t(RESPONSIBILITY_STATEMENT)}
      </label>

      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}

      <div className="marker-footer">
        <button type="button" className="link-button" onClick={onCancel} disabled={sending}>
          {t(cancelLabel)}
        </button>
        <button type="button" onClick={confirm} disabled={!accepted || sending}>
          {sending ? t(sendingLabel) : t(sendLabel)}
        </button>
      </div>
    </section>
  )
}
