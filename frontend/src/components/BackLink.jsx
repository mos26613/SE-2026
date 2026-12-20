import { Link } from 'react-router-dom'
import Icon from './Icon'

/**
 * "← Back to …" at the top left of a page (Bug AB#618), where people look for the way back.
 * Same text and address as the plain link it replaces; the arrow is decoration.
 */
export default function BackLink({ to, children }) {
  return (
    <Link className="back-link" to={to}>
      <Icon name="arrowLeft" />
      {children}
    </Link>
  )
}
