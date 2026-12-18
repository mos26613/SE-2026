import Icon from './Icon'

/**
 * A page's title with an icon tile, like the dashboard's logo next to "My tasks" (Bug AB#625).
 * The icon is decoration; the <h1> is the page's name.
 */
export default function PageTitle({ icon, children }) {
  return (
    <div className="page-title">
      <span className="page-title-icon"><Icon name={icon} /></span>
      <h1>{children}</h1>
    </div>
  )
}
