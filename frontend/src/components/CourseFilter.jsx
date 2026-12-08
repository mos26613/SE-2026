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
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          <option value={ALL_COURSES}>All courses</option>
          {courses.map((c) => (
            <option key={c.key} value={c.key} dir="auto">
              {c.name} ({c.task_count})
            </option>
          ))}
        </select>
      </label>
      {value && (
        <button type="button" className="link-button" onClick={() => onChange(ALL_COURSES)}>
          Show all courses
        </button>
      )}
    </div>
  )
}
