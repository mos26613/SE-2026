import { useId } from 'react'
import Icon from './Icon'
import { ALL_COURSES } from '../tasks/courseFilter'
import { displayCourseName } from '../tasks/courseName'
import { useT } from '../i18n'

/**
 * Filter the dashboard by course (User Story 4.3.2, AB#28, task AB#80).
 *
 * A dropdown: "All courses" and each of the student's courses with its number of tasks. The chosen
 * course is remembered between sessions by the dashboard (tasks/courseFilter.js). Hidden when the
 * student has tasks from one course only: there is nothing to choose.
 */
export default function CourseFilter({ courses, value, onChange }) {
  const t = useT()
  const id = useId()
  if (courses.length < 2 && !value) return null
  return (
    <div className="course-filter">
      {/* "All courses" in the box already says what it is, so the label is for screen readers only
          (Bug AB#624). */}
      <label htmlFor={id} className="visually-hidden">{t('Course')}</label>
      {/* The × sits inside the box, like the search box's (Bug AB#622); same name as the old link,
          as hidden text so finding the box by its label "Course" never finds the button too. */}
      <span className={`course-select${value ? ' has-value' : ''}`}>
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value={ALL_COURSES}>{t('All courses')}</option>
          {courses.map((c) => (
            <option key={c.key} value={c.key} dir="auto">
              {displayCourseName(c.name)} ({c.task_count})
            </option>
          ))}
        </select>
        {value && (
          <button type="button" className="course-clear" title={t('Show all courses')} onClick={() => onChange(ALL_COURSES)}>
            <Icon name="close" />
            <span className="visually-hidden">{t('Show all courses')}</span>
          </button>
        )}
      </span>
    </div>
  )
}
