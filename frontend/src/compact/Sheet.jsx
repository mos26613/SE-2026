import { useEffect, useId, useRef } from 'react'
import Icon from '../components/Icon'
import { t } from '../i18n'

/**
 * A panel over the page (US 4.1.7): it rises from the bottom on a phone, and opens as a small window under
 * its button (`top`, in pixels) on a tablet. The browser's own <dialog> keeps the focus inside, closes on
 * Escape and on Android's Back, and returns the focus to the button. A tap outside closes it too.
 * `children` is a function that gets `close`.
 */
export default function Sheet({ title, top, onClose, children }) {
  const id = useId()
  const dialog = useRef(null)

  useEffect(() => {
    const box = dialog.current
    if (box.showModal) box.showModal()
    else box.setAttribute('open', '')
  }, [])

  // Closing the dialog fires its "close" event, which tells the page.
  function close() {
    if (dialog.current?.close) dialog.current.close()
    else onClose()
  }

  return (
    <dialog
      ref={dialog}
      className="sheet"
      style={{ '--sheet-top': `${Math.round(top)}px` }}
      aria-labelledby={id}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) close() // the shade around the panel
      }}
    >
      <div className="sheet-body">
        <div className="sheet-head">
          <h2 id={id}>{title}</h2>
          <button type="button" className="sheet-close" onClick={close} aria-label={t('Close')}><Icon name="close" /></button>
        </div>
        {children(close)}
      </div>
    </dialog>
  )
}
