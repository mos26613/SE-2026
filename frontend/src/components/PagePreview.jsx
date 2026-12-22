import { useEffect, useRef } from 'react'
import { t, useT } from '../i18n'

/**
 * One page, large, over the page (Bug AB#640): the student looks at it before removing it, or just
 * checks that every marked area is black. `onRemove` adds "Remove this page"; without it the page is
 * only shown. Escape, the Close button or a click outside closes it.
 */
export default function PagePreview({ page, number, onRemove, onClose }) {
  useT()
  const close = useRef(null)

  useEffect(() => {
    close.current?.focus()
    const onKey = (event) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="page-preview-backdrop" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={t('Page {n}', { n: number })} className="page-preview">
        <img src={page.url} alt={t('Page {n}, large', { n: number })} />
        <div className="marker-footer">
          {onRemove ? (
            <>
              <span>{t('Remove this page? It will not be sent.')}</span>
              <button type="button" className="link-button" onClick={onClose} ref={close}>{t('Keep the page')}</button>
              <button type="button" onClick={onRemove}>{t('Remove the page')}</button>
            </>
          ) : (
            <button type="button" onClick={onClose} ref={close}>{t('Close')}</button>
          )}
        </div>
      </div>
    </div>
  )
}
