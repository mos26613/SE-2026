import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import Icon from './Icon'

/**
 * A small "⋯" options menu (Bug AB#631): the less frequent actions of a task card, each with an icon.
 *
 * `label` names the button ("More actions"); `items` are { key, label, icon, onClick } or
 * { key, label, icon, href } (a link, opened in a new tab) or { key, label, icon, to } (a page of the
 * app). `danger` colours an item red; `disabled` greys it out.
 * The menu opens above the button (over the card), closes on a choice, a click outside or Escape, and can be used
 * with the keyboard: the first item gets the focus, and the arrow keys move between items.
 */
export default function MoreMenu({ label, items, disabled = false }) {
  const [open, setOpen] = useState(false)
  const box = useRef(null)
  const button = useRef(null)
  const id = useId()

  useEffect(() => {
    if (!open) return undefined
    box.current?.querySelector('[role="menuitem"]')?.focus() // the keyboard starts on the first item
    const onPointer = (event) => {
      if (!box.current?.contains(event.target)) setOpen(false)
    }
    const onKey = (event) => {
      if (event.key === 'Escape') {
        setOpen(false)
        button.current?.focus()
      }
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('touchstart', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('touchstart', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  function moveFocus(event) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const entries = [...box.current.querySelectorAll('[role="menuitem"]')]
    const at = entries.indexOf(document.activeElement)
    const next = event.key === 'ArrowDown' ? (at + 1) % entries.length : (at - 1 + entries.length) % entries.length
    entries[next]?.focus()
  }

  return (
    <div className="more-menu" ref={box}>
      <button
        ref={button}
        type="button"
        className="icon-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={label}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="more" className="icon-more" />
        <span className="visually-hidden">{label}</span>
      </button>
      {open && (
        <ul id={id} className="more-menu-list" role="menu" aria-label={label} onKeyDown={moveFocus}>
          {items.map((item) => (
            <li key={item.key} role="none">
              {item.to ? (
                <Link role="menuitem" className="more-menu-item" to={item.to} onClick={() => setOpen(false)}>
                  <Icon name={item.icon} />
                  {item.label}
                </Link>
              ) : item.href ? (
                <a
                  role="menuitem"
                  className="more-menu-item"
                  href={item.href}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => setOpen(false)}
                >
                  <Icon name={item.icon} />
                  {item.label}
                </a>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  className={`more-menu-item${item.danger ? ' danger' : ''}`}
                  disabled={item.disabled}
                  onClick={() => {
                    setOpen(false)
                    item.onClick()
                  }}
                >
                  <Icon name={item.icon} />
                  {item.label}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
