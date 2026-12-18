import { useId, useState } from 'react'
import Icon from './Icon'
import { useT } from '../i18n'

/**
 * A labelled password box with an eye button that shows or hides what was typed (Bug AB#620).
 * `label` is the visible label; every other prop goes to the <input>. The button sits outside the
 * <label>, so the box's name stays just the label ("Password"), and the button has its own name
 * ("Show password" / "Hide password", as hidden text rather than aria-label, so finding the box
 * by its label never finds the button too). It never submits the form, and starts hidden.
 */
export default function PasswordInput({ label, ...inputProps }) {
  const t = useT()
  const id = useId()
  const [shown, setShown] = useState(false)
  return (
    <div className="password-label">
      <label htmlFor={id}>{label}</label>
      <span className="password-field">
        <input {...inputProps} id={id} type={shown ? 'text' : 'password'} />
        <button
          type="button"
          className="password-toggle"
          aria-pressed={shown}
          title={shown ? t('Hide password') : t('Show password')}
          onClick={() => setShown((s) => !s)}
        >
          <Icon name={shown ? 'eyeOff' : 'eye'} />
          <span className="visually-hidden">{shown ? t('Hide password') : t('Show password')}</span>
        </button>
      </span>
    </div>
  )
}
