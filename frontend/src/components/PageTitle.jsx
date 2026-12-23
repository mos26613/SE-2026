import Icon from './Icon'
import { useT } from '../i18n'
import '../lazyPages.css'

/**
 * A page's title with an icon tile, like the dashboard's logo next to "My tasks" (Bug AB#625).
 * The icon is decoration; the <h1> is the page's name.
 */
export default function PageTitle({ icon, children }) {
  const t = useT() // pages pass the English title (Bug AB#626)
  return (
    <div className="page-title">
      <span className="page-title-icon"><Icon name={icon} /></span>
      <h1>{typeof children === 'string' ? t(children) : children}</h1>
    </div>
  )
}
