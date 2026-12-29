import { useLayoutEffect, useRef, useState } from 'react'
import DeadlineFilter from '../components/DeadlineFilter'
import Icon from '../components/Icon'
import SearchBar from '../components/SearchBar'
import SyncNowButton from '../components/SyncNowButton'
import { THEME_OPTIONS } from '../components/ThemeSwitch'
import { formatDeadline } from '../format'
import { dateFormatter, loadLanguage, plural, setLanguage, t, useLanguage } from '../i18n'
import { ALL_COURSES, filterByCourse } from '../tasks/courseFilter'
import { displayCourseName } from '../tasks/courseName'
import { NO_FILTER, RANGES, describeFilter, filterTasks, isFiltering, israelDay } from '../tasks/filters'
import { saveTheme, storedTheme } from '../theme/colorScheme'
import Sheet from './Sheet'

// The counts of the desktop's widgets and its common ranges, as one row of buttons.
export const QUICK_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'day', label: '24 hours' },
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'This month' },
]
const LANGUAGES = [{ value: 'en', label: 'English' }, { value: 'he', label: 'עברית' }]
const TIME = { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' }

function updatedText(syncedAt, now) {
  if (!syncedAt) return t('No sync from Moodle yet')
  const date = new Date(syncedAt)
  return israelDay(date) === israelDay(now)
    ? t('Updated today, {time}', { time: dateFormatter(TIME).format(date) })
    : t('Updated {time}', { time: formatDeadline(syncedAt) })
}

/**
 * The top of the dashboard on a phone or a tablet (User Story 4.1.7, AB#672): the title with the last
 * update, a search button and a settings button; under them one row with the counts, which are also the
 * common filters, and a button for every filter. A filter chosen there shows as a tag that a tap removes.
 *
 * The filters, the search and the counts are the desktop's own (tasks/filters.js, SearchBar, …): only the
 * arrangement is different. `tasks` are the student's tasks without the trash.
 */
export default function CompactTop({ ready, tasks, now, syncedAt, onSynced, onSignOut, onSearch, filtersOff, filter, onFilter, courses, course, onCourse }) {
  const [searching, setSearching] = useState(false)
  const [sheet, setSheet] = useState(null) // { name: 'filter' | 'settings', top }
  const box = useRef(null)
  const searchButton = useRef(null)
  const hasTasks = ready && tasks.length > 0

  // In the same tap that opened it, so the phone shows its keyboard.
  useLayoutEffect(() => {
    if (searching) box.current?.querySelector('input')?.focus()
  }, [searching])

  function closeSearch() {
    onSearch('')
    setSearching(false)
    setTimeout(() => searchButton.current?.focus())
  }
  const open = (name) => (event) => setSheet({ name, top: Math.max(0, event.currentTarget.getBoundingClientRect().bottom) + 8 })

  const on = isFiltering(filter, now)
  const range = on ? filter.range : 'all'
  const tagged = course !== ALL_COURSES || !QUICK_FILTERS.some((f) => f.key === range)
  const tags = []
  if (on) {
    const known = [...QUICK_FILTERS, ...RANGES].find((f) => f.key === range && range !== 'custom')
    tags.push({ key: 'range', name: known ? t(known.label) : describeFilter(filter, now), remove: () => onFilter(NO_FILTER) })
  }
  if (course !== ALL_COURSES) {
    tags.push({ key: 'course', name: displayCourseName(courses.find((c) => c.key === course)?.name ?? ''), remove: () => onCourse(ALL_COURSES) })
  }
  // Finished tasks stay in the list, in their own section, but the counts are of what is left to do: the texts say "open".
  const openTasks = tasks.filter((task) => task.status !== 'done')
  const shown = filterByCourse(filterTasks(openTasks, filter, now), course).length

  return (
    <header className="compact-top" ref={box}>
      {searching ? (
        <div className="compact-search">
          <h1 className="visually-hidden">{t('My tasks')}</h1>
          <SearchBar onSearch={onSearch} />
          <button type="button" className="round-button" onClick={closeSearch} aria-label={t('Close the search')}>
            <Icon name="close" />
          </button>
        </div>
      ) : (
        <div className="compact-title">
          <span className="brand-mark"><Icon name="check" /></span>
          <div>
            <h1>{t('My tasks')}</h1>
            {ready && <p>{syncedAt && <span className="sync-dot" aria-hidden="true" />}{updatedText(syncedAt, now)}</p>}
          </div>
          {hasTasks && !filtersOff && (
            <button type="button" className="round-button" ref={searchButton} onClick={() => setSearching(true)} aria-label={t('Search tasks')}>
              <Icon name="search" />
            </button>
          )}
          <button type="button" className="round-button" onClick={open('settings')} aria-label={t('Settings')} aria-haspopup="dialog">
            <Icon name="sliders" />
          </button>
        </div>
      )}

      {hasTasks && !filtersOff && !searching && (
        <div className="quick-filters">
          <div className="quick-filter-row" role="group" aria-label={t('Filter')}>
            {tagged
              ? tags.map((tag) => (
                <button key={tag.key} type="button" className="chip" aria-pressed="true" aria-label={t('Remove the filter: {name}', { name: tag.name })} onClick={tag.remove}>
                  <span dir="auto">{tag.name}</span> <Icon name="close" />
                </button>
              ))
              : QUICK_FILTERS.map((f) => {
                const count = filterTasks(openTasks, { ...NO_FILTER, range: f.key }, now).length
                return (
                  <button
                    key={f.key}
                    type="button"
                    className={`chip${f.key === 'overdue' && count > 0 ? ' chip-alert' : ''}`}
                    aria-pressed={range === f.key}
                    onClick={() => onFilter({ ...NO_FILTER, range: f.key })}
                  >
                    {t(f.label)} <b>{f.key === 'all' ? plural(count, '1 open', '{n} open') : count}</b>
                  </button>
                )
              })}
          </div>
          <button type="button" className={`round-button${tagged ? ' active' : ''}`} onClick={open('filter')} aria-label={t('All filters')} aria-haspopup="dialog">
            <Icon name="filter" />
          </button>
        </div>
      )}

      {sheet?.name === 'filter' && (
        <Sheet title={t('Filter')} top={sheet.top} onClose={() => setSheet(null)}>
          {(close) => (
            <>
              <h3>{t('When')}</h3>
              <DeadlineFilter filter={filter} onChange={onFilter} everyRange />
              {courses.length > 1 && (
                <>
                  <h3 id="sheet-course">{t('Course')}</h3>
                  <div className="chip-list" role="group" aria-labelledby="sheet-course">
                    {[{ key: ALL_COURSES, name: null }, ...courses].map((c) => (
                      <button key={c.key} type="button" className="chip" aria-pressed={course === c.key} onClick={() => onCourse(c.key)}>
                        {c.name === null ? t('All courses') : <span dir="auto">{displayCourseName(c.name)}</span>}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <div className="sheet-actions">
                <button type="button" className="sheet-clear" disabled={range === 'all' && course === ALL_COURSES && filter.range !== 'custom'} onClick={() => { onFilter(NO_FILTER); onCourse(ALL_COURSES) }}>
                  {t('Clear')}
                </button>
                <button type="button" className="sheet-done" onClick={close}>{plural(shown, 'Show 1 open task', 'Show {n} open tasks')}</button>
              </div>
            </>
          )}
        </Sheet>
      )}
      {sheet?.name === 'settings' && (
        <Sheet title={t('Settings')} top={sheet.top} onClose={() => setSheet(null)}>
          {() => <Settings updated={ready ? updatedText(syncedAt, now) : ''} onSynced={onSynced} onSignOut={onSignOut} />}
        </Sheet>
      )}
    </header>
  )
}

function Settings({ updated, onSynced, onSignOut }) {
  const language = useLanguage()
  const [theme, setTheme] = useState(storedTheme)

  async function chooseLanguage(next) {
    try {
      await loadLanguage(next)
      setLanguage(next)
    } catch {
      // the Hebrew texts could not be downloaded: stay in this language, the button still works later
    }
  }

  return (
    <>
      <div className="setting setting-sync">
        <p>
          <strong>{t('Sync from Moodle')}</strong>
          <small>{updated}</small>
        </p>
        <SyncNowButton onSynced={onSynced} />
      </div>
      <Choice
        label={t('Language')}
        options={LANGUAGES}
        value={language}
        onChoose={chooseLanguage}
      />
      <Choice
        label={t('Colour theme')}
        options={THEME_OPTIONS.map((o) => ({ value: o.value, label: t(o.label) }))}
        value={theme}
        onChoose={(value) => {
          setTheme(value)
          saveTheme(value)
        }}
      />
      <button type="button" className="setting setting-out" onClick={onSignOut}>
        <Icon name="logout" /> {t('Sign out')}
      </button>
    </>
  )
}

function Choice({ label, options, value, onChoose }) {
  return (
    <div className="setting">
      <strong>{label}</strong>
      <div className="choice" role="group" aria-label={label}>
        {options.map((o) => (
          <button key={o.value} type="button" aria-pressed={value === o.value} className="choice-option" onClick={() => onChoose(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  )
}
