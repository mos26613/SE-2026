import Icon from './Icon'
import { ALL_COURSES } from '../tasks/courseFilter'

/**
 * Filter the dashboard by course (User Story 4.3.2, AB#28, task AB#80).
 *
 * A dropdown: "All courses" and each of the student's courses with its number of tasks. The chosen
 * course is remembered between sessions by the dashboard (tasks/courseFilter.js). Hidden when the
 * student has tasks from one course only: there is nothing to choose.
 */
export default function CourseFilter({ courses, value, onChange }) {
  if (courses.length < 2 && !value) return null
  return (
    <div className="course-filter">
      <label>
        Course{' '}
        <span className="course-select">
          <select value={value} onChange={(e) => onChange(e.target.value)}>
            <option value={ALL_COURSES}>All courses</option>
            {courses.map((c) => (
              <option key={c.key} value={c.key} dir="auto">
                {c.name} ({c.task_count})
              </option>
            ))}
          </select>
        </span>
      </label>
      {/* An × at the end of the box, like the search box's (Bug AB#620); same name as the old link. */}
      {value && (
        <button type="button" className="course-clear" aria-label="Show all courses" title="Show all courses" onClick={() => onChange(ALL_COURSES)}>
          <Icon name="close" />
        </button>
      )}
    </div>
  )
}
