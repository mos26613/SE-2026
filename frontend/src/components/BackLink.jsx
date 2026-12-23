import { Link } from 'react-router-dom'
import { useT } from '../i18n'
import Icon from './Icon'
import LanguageToggle from './LanguageToggle'
import '../lazyPages.css'

/**
 * "← Back to …" at the top start of a page (Bug AB#618), where people look for the way back. In
 * Hebrew it is at the top right and the arrow points right (Bug AB#626).
 * Same text and address as the plain link it replaces; the arrow is decoration.
 *
 * Every page with a way back also gets the language button (Bug AB#626), across from it at the top end
 * of the page. The text is translated here, so pages pass the English: <BackLink to="/">Back to my tasks</BackLink>.
 */
export default function BackLink({ to, children }) {
  const t = useT()
  return (
    <>
      <Link className="back-link" to={to}>
        <Icon name="arrowLeft" />
        {typeof children === 'string' ? t(children) : children}
      </Link>
      <LanguageToggle className="page-lang" />
    </>
  )
}
