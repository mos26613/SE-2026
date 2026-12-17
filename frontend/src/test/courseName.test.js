// Bug AB#622: show the course name without the Moodle course code.
import { describe, expect, it } from 'vitest'
import { displayCourseName } from '../tasks/courseName'

describe('displayCourseName', () => {
  it('drops the "<number>.<semester>.<year> - " code that Moodle puts first', () => {
    expect(displayCourseName('151131.2.5787 - קומפיילרים ומתרגמים')).toBe('קומפיילרים ומתרגמים')
    expect(displayCourseName('150221.2.5787 - בסיסי נתונים')).toBe('בסיסי נתונים')
    expect(displayCourseName('151060.2.5787 – הנדסת תכנה')).toBe('הנדסת תכנה') // en dash
  })

  it('keeps names without a code, and a name that is only a code', () => {
    expect(displayCourseName('Linear Algebra')).toBe('Linear Algebra')
    expect(displayCourseName('Physics 1')).toBe('Physics 1')
    expect(displayCourseName('  Data Structures ')).toBe('Data Structures')
    expect(displayCourseName('151131.2.5787')).toBe('151131.2.5787')
    expect(displayCourseName(null)).toBe('')
  })
})
