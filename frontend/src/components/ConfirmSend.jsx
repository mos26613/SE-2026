import { useState } from 'react'

/**
 * User Story 5.2.3 (AB#562): the student reviews exactly what will be sent, and confirms it.
 *
 * Shared by every screen that sends the student's own content to the AI:
 *   - the marking screen (/redact): the flattened pages (5.2.2) or the text with [הוסתר];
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
 */
export const RESPONSIBILITY_STATEMENT =
  'I checked everything above. I am responsible for marking all personal information (names, ID numbers, emails), and anything I did not mark will be sent to the AI as it is.'

export default function ConfirmSend({
  content,
  children,
  sendLabel = 'Send',
  sendingLabel = 'Sending…',
  cancelLabel = 'Back to marking',
  sending = false,
  error = '',
  onConfirm,
  onCancel,
}) {
  const [accepted, setAccepted] = useState(false)

  function confirm() {
    if (!accepted || sending) return
    onConfirm?.({ confirmed: true })
  }

  const pages = content?.kind === 'file' ? content.pages : []

  return (
    <section aria-label="Review before sending" className="confirm-send">
      <h2>This is exactly what will be sent</h2>

      {pages.length > 0 && (
        <>
          <p className="hint">
            {pages.length === 1 ? 'One page' : `${pages.length} pages`}, as plain images. Check that every
            marked area is black and that nothing else should be hidden.
          </p>
          <ol className="sent-pages">
            {pages.map((page, i) => (
              <li key={page.url}>
                <figure>
                  <img src={page.url} alt={`Page ${i + 1} of ${pages.length}, as it will be sent`} />
                  <figcaption>
                    {page.name} · {page.width} × {page.height}
                  </figcaption>
                </figure>
              </li>
            ))}
          </ol>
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
        {RESPONSIBILITY_STATEMENT}
      </label>

      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}

      <div className="marker-footer">
        <button type="button" className="link-button" onClick={onCancel} disabled={sending}>
          {cancelLabel}
        </button>
        <button type="button" onClick={confirm} disabled={!accepted || sending}>
          {sending ? sendingLabel : sendLabel}
        </button>
      </div>
    </section>
  )
}
