import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { exportTaskToGoogle, fetchDashboard, markTasksSeen, updateTask } from '../api'
import { supabase } from '../supabase'
import ChatPanel, { clearChatHistory } from '../components/ChatPanel'
import CourseFilter from '../components/CourseFilter'
import DeadlineFilter from '../components/DeadlineFilter'
import Icon from '../components/Icon'
import SearchBar from '../components/SearchBar'
import SummaryWidgets from '../components/SummaryWidgets'
import TaskCard from '../components/TaskCard'
import { useNow } from '../tasks/countdown'
import { ALL_COURSES, coursesFromTasks, filterByCourse, readSavedCourse, saveCourse, userIdFromToken } from '../tasks/courseFilter'
import { formatDeadline } from '../format'
import { clearDashboardCache, readDashboardCache, writeDashboardCache } from '../tasks/dashboardCache'
import { NO_FILTER, describeFilter, filterTasks, isFiltering, readFilter, writeFilter } from '../tasks/filters'
import { groupIntoSections, inTrash } from '../tasks/sections'
import { readDoneHidden, saveDoneHidden } from '../tasks/doneSection'
import { lastSyncedAt } from '../tasks/synced'
import { useTaskSearch } from '../tasks/useTaskSearch'
import { displayCourseName } from '../tasks/courseName'
import LanguageToggle from '../components/LanguageToggle'
import ThemeSwitch from '../components/ThemeSwitch'
import { useCompact } from '../compact/useCompact'
import { dateFormatter, plural, t, useT } from '../i18n'
// US 2.2.5 (AB#634): loaded after the dashboard, with its own CSS, so the first page stays within its budget.
const SyncNowButton = lazy(() => import('../components/SyncNowButton'))
// AB#661: "New from Moodle", and the new tasks the AI hid, loaded only when "Show" lists them.
const NewFromMoodle = lazy(() => import('../components/NewFromMoodle'))
const SyncHiddenTasks = lazy(() => import('../components/SyncHiddenTasks'))

// US 4.1.7 (AB#672): the top of the page on a phone or a tablet.
const CompactTop = lazy(() => import('../compact/CompactShell').then((m) => ({ default: m.CompactTop })))

const TIME = { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' }

function formatSavedAt(savedAt) {
  return dateFormatter(TIME).format(new Date(savedAt))
}

const coursesText = (n) => plural(n, '1 course', '{n} courses')

/**
 * User Story 4.1.1 (AB#19): all upcoming tasks from all synced courses on one screen.
 *
 * Layout (docs/ui/dashboard.md):
 *   header (title, the sync badge and Sign out in the corner, then Calendar, Appeal a grade and
 *     Trash (US 4.1.6, with the number of tasks in it) as buttons with icons (Bugs AB#617, AB#621); Google Calendar and the export are tabs of the Calendar page (US 4.3.5, AB#607))
 *   summary widgets: overdue / due today / this week (US 4.1.3, AB#21)
 *   task list, soonest deadline first, in date sections: Overdue, Today, Tomorrow,
 *     This week, Later, No deadline (US 4.2.1, AB#23, see tasks/sections.js); each task has the
 *     student's notes and the "deadline changed" notice (US 3.3.3, AB#418)
 *   study assistant chat, bottom corner (US 5.3.1, AB#43)
 *   search box above the list (US 4.3.1, AB#27): while it has text, the list shows the matching
 *     tasks instead of the sections, best match first, with the searched words marked
 *   deadline filter under the search box (US 4.2.2, AB#24): All / Today / This week / This month /
 *     Custom range, kept in the URL (?due=week). It filters the sections and the search results;
 *     the summary widgets keep counting every task (see tasks/filters.js)
 *   course filter next to it (US 4.3.2, AB#28): a dropdown of the student's courses, remembered in
 *     this browser between sessions; it combines with the deadline filter and the search
 *
 * On a phone or a tablet (US 4.1.7, AB#672) CompactTop takes the place of the header, the widgets and the
 * filters, and the menu bar (compact/CompactShell.jsx) opens the assistant.
 *
 * Loading (US 4.1.2, AB#20, docs/performance/dashboard_load.md): one request, GET /api/dashboard,
 * for the list and the counts. The last list this tab saw is shown at once while it loads.
 */
// The first state: the tasks this tab saw last time, if any, so they appear at once (US 4.1.2).
function initialState(token) {
  const cached = readDashboardCache(token)
  // `calendar` (US 4.4.2) is not cached: until the fresh answer arrives the "Add to calendar" button is hidden.
  if (!cached) return { status: 'loading', tasks: [], summary: null, calendar: null, lastSyncedAt: null, savedAt: null, refreshing: false, error: '' }
  return {
    status: 'ready', tasks: cached.tasks, summary: cached.summary, calendar: null, lastSyncedAt: cached.lastSyncedAt, savedAt: cached.savedAt, refreshing: true, error: '',
  }
}

export default function DashboardPage({ token }) {
  useT()
  const navigate = useNavigate()
  const compact = useCompact()
  const [state, setState] = useState(() => initialState(token))
  const [query, setQuery] = useState('')
  const [doneHidden, setDoneHidden] = useState(readDoneHidden) // Bug AB#636
  // AB#661: "Show" on the "New from Moodle" notice lists only the new and changed tasks (a Set of
  // moodle_id, taken when it was pressed, so a sync meanwhile adds nothing to it) and, under them, the new
  // ones the AI hid; null for the usual list. While it is on, the filters and the search wait.
  const [changed, setChanged] = useState(null) // { ids: Set, hiddenIds: string[] }
  const changedIds = changed?.ids ?? null
  const toggleDone = () => {
    setDoneHidden((hidden) => {
      saveDoneHidden(!hidden)
      return !hidden
    })
  }
  // The deadline filter is the URL's (US 4.2.2): a reload or a shared link shows the same view.
  // replace: changing the filter doesn't fill the browser history with one entry per click.
  const [searchParams, setSearchParams] = useSearchParams()
  const filter = readFilter(searchParams)
  const setFilter = useCallback(
    (next) => setSearchParams((params) => writeFilter(params, next), { replace: true }),
    [setSearchParams],
  )

  // The course filter (US 4.3.2) is remembered between sessions, for each student (tasks/courseFilter.js).
  const userId = userIdFromToken(token)
  const [course, setCourseState] = useState(() => readSavedCourse(userId))
  const setCourse = useCallback((key) => {
    setCourseState(key)
    saveCourse(userId, key)
  }, [userId])

  const signOut = useCallback(async () => {
    clearChatHistory() // the conversation belongs to this login session (US 5.3.1)
    clearDashboardCache() // and so do the saved tasks (US 4.1.2)
    await supabase.auth.signOut()
    navigate('/login', { replace: true })
  }, [navigate])

  // One request for the list and the widget counts (US 4.1.2). While tasks are on screen (saved from
  // last time, or Retry after a failed refresh) they stay there and the fresh list replaces them.
  // Only the newest request may change the page (Bug AB#645): on a slow connection an older answer can
  // arrive last, and would show a task that was just marked as done as open again.
  const newestLoad = useRef(0)
  const loading = useRef(false)
  const load = useCallback(async () => {
    const number = ++newestLoad.current
    const isOld = () => number !== newestLoad.current
    loading.current = true
    setState((s) => (s.status === 'ready' ? { ...s, refreshing: true, error: '' } : { ...s, status: 'loading', error: '' }))
    try {
      const {
        tasks, summary, calendar = null, last_synced_at: syncTime = null, hidden_by_ai: hiddenByAi = 0, unseen_hidden: unseenHidden = [],
        task_reminders: taskReminders = [],
      } = await fetchDashboard(token)
      if (isOld()) return
      setState({
        status: 'ready', tasks, summary, calendar, hiddenByAi, unseenHidden, taskReminders, lastSyncedAt: syncTime, savedAt: Date.now(),
        refreshing: false, error: '',
      })
    } catch (err) {
      if (err.status === 401) {
        await signOut()
        return
      }
      if (isOld()) return
      setState((s) =>
        s.status === 'ready'
          ? { ...s, refreshing: false, error: err.message } // keep showing the saved tasks
          : { status: 'error', tasks: [], summary: null, calendar: null, lastSyncedAt: null, savedAt: null, refreshing: false, error: err.message },
      )
    } finally {
      if (!isOld()) loading.current = false
    }
  }, [token, signOut])

  useEffect(() => {
    load()
  }, [load])

  const drafts = useRef(new Map()).current // the notes being typed, see TaskCard (Bug AB#656)

  // Free-text search (US 4.3.1): the box sends its text 250 ms after the last key press.
  const search = useTaskSearch(token, query, signOut)
  const searching = query.trim() !== ''
  const { replaceTask } = search

  // Notes, "Got it" on the deadline notice (US 3.3.3) and Mark as done / Reopen (Bug AB#597). The saved
  // task replaces the old one in the list; after a status change the widget counts are read again. An expired session signs out like everywhere else; any other error goes back to the
  // card, which shows it.
  const saveTask = useCallback(async (moodleId, changes) => {
    try {
      const updated = await updateTask(token, moodleId, changes)
      setState((s) => ({ ...s, tasks: s.tasks.map((t) => (t.moodle_id === moodleId ? updated : t)) }))
      replaceTask(updated) // the same task in the search results, if it is there
      // The widgets count open tasks only (summary.py). A refresh that started before this save may not
      // have it yet, so it is asked again.
      if ('status' in changes || loading.current) load()
    } catch (err) {
      if (err.status === 401) {
        await signOut()
        return
      }
      throw err
    }
  }, [token, signOut, replaceTask, load])

  // Whatever is on screen is saved for the next visit, with the time it came from the server
  // (a saved note included).
  // US 4.4.2: add one deadline to Google Calendar from its card; the card then shows "In calendar".
  const addToCalendar = useCallback(async (moodleId) => {
    try {
      await exportTaskToGoogle(token, moodleId)
    } catch (err) {
      if (err.status === 401) {
        await signOut()
        return
      }
      throw err
    }
    const addedAt = new Date().toISOString()
    setState((s) => (s.calendar
      ? { ...s, calendar: { ...s.calendar, in_calendar: { ...s.calendar.in_calendar, [moodleId]: addedAt } } }
      : s))
  }, [token, signOut])
  // US 4.4.5 (AB#668): the reminders set from tasks come with GET /api/dashboard (still one request), and
  // after a change the dashboard is read again. Not cached: until the fresh answer the cards show none.
  const remindersFor = (task) => ({
    items: (state.taskReminders ?? []).filter((r) => r.moodle_id === task.moodle_id && new Date(r.starts_at) > now),
    token,
    onChanged: load,
  })
  const calendarFor = (task) =>
    state.calendar?.connected
      ? { connected: true, addedAt: state.calendar.in_calendar?.[task.moodle_id] ?? null, onAdd: () => addToCalendar(task.moodle_id) }
      : state.calendar
        ? { connected: false } // the card's menu offers to connect Google Calendar (Bug AB#631)
        : null

  useEffect(() => {
    if (state.status === 'ready' && state.savedAt !== null) {
      writeDashboardCache(token, {
        tasks: state.tasks, summary: state.summary, lastSyncedAt: state.lastSyncedAt, savedAt: state.savedAt,
      })
    }
  }, [token, state.status, state.tasks, state.summary, state.lastSyncedAt, state.savedAt])

  // US 4.1.2 (AB#20): the moment the student first sees their tasks, for measuring the load time
  // (docs/performance/dashboard_load.md). Read it with performance.getEntriesByName('dashboard-ready').
  const ready = state.status === 'ready'
  useEffect(() => {
    if (ready && performance.getEntriesByName('dashboard-ready').length === 0) performance.mark('dashboard-ready')
  }, [ready])

  // The shared clock of the countdowns (US 4.2.3): sections, badges and timers move together, and a
  // task that passes its deadline while the page is open moves to Overdue without a reload.
  // Ticks every 30 s here, which is enough for sections and badges (they don't show seconds).
  const now = new Date(useNow())
  // Tasks in the trash (US 4.1.6) are only on the Trash page; the dashboard shows how many there are.
  const listed = state.tasks.filter((t) => !inTrash(t))
  // The Trash page also lists what the AI marked as not relevant (Bug AB#655).
  const trashCount = state.tasks.length - listed.length + (state.hiddenByAi ?? 0)
  const courses = coursesFromTasks(listed)
  // A remembered course that has no tasks any more: show all courses rather than an empty list.
  const activeCourse = courses.some((c) => c.key === course) ? course : ALL_COURSES
  const courseName = displayCourseName(courses.find((c) => c.key === activeCourse)?.name ?? '')
  // AB#661: what is new from Moodle since the student last looked (the server keeps it, see NewFromMoodle).
  const unseen = listed.filter((task) => task.unseen)
  const unseenHidden = state.unseenHidden ?? []
  const showNew = () => setChanged({ ids: new Set(unseen.map((task) => task.moodle_id)), hiddenIds: unseenHidden })
  // "Show all" or ×: the tasks the notice showed are seen, at once on screen. If saving fails, the list
  // loads again and the notice comes back.
  const doneWithNew = async () => {
    const ids = changed ? [...changed.ids, ...changed.hiddenIds] : [...unseen.map((task) => task.moodle_id), ...unseenHidden]
    const seen = new Set(ids)
    setChanged(null)
    setState((s) => ({
      ...s,
      tasks: s.tasks.map((task) => (seen.has(task.moodle_id) ? { ...task, unseen: null } : task)),
      unseenHidden: (s.unseenHidden ?? []).filter((id) => !seen.has(id)),
    }))
    try {
      await markTasksSeen(token, ids)
    } catch (err) {
      if (err.status === 401) await signOut()
      else load()
    }
  }
  // A restored task joins the list above, where it now is, and the list loads again.
  const restoredFromSync = (moodleId) => {
    setChanged((c) => (c ? { ...c, ids: new Set([...c.ids, moodleId]) } : c))
    load()
  }
  const changedView = changedIds !== null
  const filtering = !changedView && (isFiltering(filter, now) || activeCourse !== ALL_COURSES)
  const shown = changedView
    ? listed.filter((task) => changedIds.has(task.moodle_id))
    : filterByCourse(filterTasks(listed, filter, now), activeCourse)
  const searchingNow = searching && !changedView
  const courseCount = new Set(shown.map((t) => t.course_name ?? '')).size
  const filterText = [isFiltering(filter, now) ? describeFilter(filter, now) : '', courseName ? t('in {course}', { course: courseName }) : '']
    .filter(Boolean)
    .join(' ')
  const clearFilters = () => {
    setFilter(NO_FILTER)
    setCourse(ALL_COURSES)
  }
  // US 3.3.2: when the student last synced, so they see how fresh the list is. Bug AB#637: a sync that
  // found no changes counts too.
  const syncedAt = lastSyncedAt(state.tasks, state.lastSyncedAt)

  return (
    <div className="dashboard">
      {/* US 4.1.4: keyboard users can jump past the header links straight to the tasks. */}
      <a className="skip-link" href="#main-content">{t('Skip to tasks')}</a>
      {/* Bug AB#617: the app's name on top, with a logo mark. US 4.3.5 (AB#607): one Calendar link; Google Calendar and the .ics/.csv export are its
          tabs. "Hide personal information" (/redact) is part of "Appeal a grade"; its page stays at /redact. */}
      {!compact && <header className="dashboard-header app-header">
        <div className="app-title">
          <span className="brand-mark"><Icon name="check" /></span>
          <div>
            <p className="app-name">{t('Smart Student Task Hub')}</p>
            <h1>{t('My tasks')}</h1>
          </div>
        </div>
        {/* Bug AB#621: the sync badge and Sign out in the top corner; the pages as buttons
            of their own under the title. Bug AB#626: the language button next to Sign out. */}
        <div className="header-corner">
          {/* US 3.3.2: how fresh the list is, as a badge with a green dot (Bug AB#620). US 2.2.5 (AB#634):
              the refresh icon in the same badge asks the extension to sync now, and its answer comes after
              the time; the list, and the time, load again when it is done. */}
          {state.status === 'ready' && (
            <p className="last-synced" title={syncedAt ? t('When your tasks were last checked on Moodle') : undefined}>
              {syncedAt && <span className="sync-dot" aria-hidden="true" />}
              {syncedAt ? (
                <>
                  {t('Last update from Moodle:')} <time dateTime={syncedAt}>{formatDeadline(syncedAt)}</time>
                </>
              ) : (
                t('No sync from Moodle yet')
              )}
              <Suspense fallback={null}>
                <SyncNowButton onSynced={load} />
              </Suspense>
            </p>
          )}
          <LanguageToggle />
          <div className="corner-buttons">
            <ThemeSwitch />
            <button type="button" className="sign-out" onClick={signOut}>
              <Icon name="logout" />
              <span className="sign-out-text">{t('Sign out')}</span>
            </button>
          </div>
        </div>
        {/* The three pages and the search magnifier on one row (Bug AB#622): the search opens in place. */}
        <div className="header-row">
          <nav className="header-links page-buttons" aria-label={t('Dashboard')}>
            <Link className="page-button" to="/calendar"><span className="page-button-icon"><Icon name="calendar" /></span>{t('Calendar')}</Link>
            <Link className="page-button" to="/appeal"><span className="page-button-icon"><Icon name="scale" /></span>{t('Appeal a grade')}</Link>
            {/* US 4.1.6: the tasks the student moved to the trash, with how many there are. */}
            <Link className="page-button" to="/trash"><span className="page-button-icon"><Icon name="trash" /></span>{t('Trash')}{trashCount > 0 && ` (${trashCount})`}</Link>
          </nav>
          {state.status === 'ready' && state.tasks.length > 0 && <SearchBar onSearch={setQuery} />}
        </div>
      </header>}
      {compact && (
        <Suspense fallback={null}>
          <CompactTop
            ready={state.status === 'ready'}
            tasks={listed}
            now={now}
            syncedAt={syncedAt}
            onSynced={load}
            onSignOut={signOut}
            onSearch={setQuery}
            filtersOff={changedView}
            filter={filter}
            onFilter={setFilter}
            courses={courses}
            course={activeCourse}
            onCourse={setCourse}
          />
        </Suspense>
      )}

      {state.status === 'ready' && !compact && <SummaryWidgets summary={state.summary} />}


      <main id="main-content" tabIndex={-1}>
        {state.status === 'loading' && (
          <p className="status" role="status" aria-live="polite">{t('Loading your tasks…')}</p>
        )}

        {state.status === 'error' && (
          <div className="status error" role="alert">
            <p>{state.error}</p>
            <button type="button" onClick={load}>{t('Retry')}</button>
          </div>
        )}

        {state.status === 'ready' && state.refreshing && (
          <p className="status refreshing" role="status" aria-live="polite">{t('Updating your tasks…')}</p>
        )}

        {state.status === 'ready' && state.error && (
          <div className="status error" role="alert">
            <p>
              {state.error} {t('Showing your tasks from {time}.', { time: formatSavedAt(state.savedAt) })}
            </p>
            <button type="button" onClick={load}>{t('Retry')}</button>
          </div>
        )}

        {state.status === 'ready' && state.tasks.length === 0 && trashCount === 0 && (
          <div className="status empty">
            <h2>{t('No tasks yet')}</h2>
            <p>{t('Open Moodle in Chrome with the extension installed, and your assignments will appear here after the next sync.')}</p>
          </div>
        )}

        {state.status === 'ready' && (changedView || unseen.length + unseenHidden.length > 0) && (
          <Suspense fallback={null}>
            <NewFromMoodle
              added={unseen.filter((task) => task.unseen === 'new').length}
              changed={unseen.filter((task) => task.unseen === 'changed').length}
              hidden={unseenHidden.length}
              showing={changedView}
              onShow={showNew}
              onDone={doneWithNew}
            />
          </Suspense>
        )}

        {state.status === 'ready' && state.tasks.length > 0 && !changedView && !compact && (
          <>
            {/* One toolbar row: the range and the course (Bug AB#621). The search is in the header. */}
            <div className="task-toolbar">
              <DeadlineFilter filter={filter} onChange={setFilter} />
              <CourseFilter courses={courses} value={activeCourse} onChange={setCourse} />
            </div>
          </>
        )}

        {state.status === 'ready' && state.tasks.length > 0 && searchingNow && (
          <SearchResults
            search={search}
            filter={filter}
            course={activeCourse}
            filterText={filterText}
            now={now}
            saveTask={saveTask}
            calendarFor={calendarFor}
            remindersFor={remindersFor}
            drafts={drafts}
            onClearFilter={clearFilters}
          />
        )}

        {state.status === 'ready' && changedView && shown.length === 0 && changed.hiddenIds.length === 0 && (
          <div className="status empty" role="status" aria-live="polite">
            <p>{t('The new tasks are no longer on your dashboard.')}</p>
          </div>
        )}

        {state.status === 'ready' && state.tasks.length > 0 && !searchingNow && filtering && listed.length > 0 && shown.length === 0 && (
          <div className="status empty" role="status" aria-live="polite">
            <h2>{t('No tasks {filter}', { filter: filterText })}</h2>
            <p>{t('None of your {n} tasks matches the filters.', { n: listed.length })}</p>
            <button type="button" onClick={clearFilters}>{t('Show all tasks')}</button>
          </div>
        )}

        {state.status === 'ready' && listed.length === 0 && trashCount > 0 && !searchingNow && (
          <div className="status empty">
            <h2>{t('No tasks on your dashboard')}</h2>
            <p>{t('All your tasks are in the trash. You can restore them from there.')}</p>
          </div>
        )}

        {state.status === 'ready' && shown.length > 0 && !searchingNow && (
          <>
            {(changedView || !compact) && <p className="summary">
              {changedView
                ? plural(shown.length, 'One task is new or changed since you last looked', '{n} tasks are new or changed since you last looked')
                : filtering
                ? t('{shown} of {total} tasks {filter}, from {courses}', { shown: shown.length, total: listed.length, filter: filterText, courses: coursesText(courseCount) })
                : plural(shown.length, '1 task from {courses}', '{n} tasks from {courses}', { courses: coursesText(courseCount) })}
            </p>}
            <section className="task-sections" aria-label={t('Tasks')}>
              {groupIntoSections(shown, now).map((section) => (
                <section key={section.key} className={`task-section section-${section.key}`} aria-labelledby={`section-${section.key}`}>
                  <h2 id={`section-${section.key}`} className="section-title">
                    {section.key === 'done' ? (
                      // Bug AB#636: the Done heading folds the section away (and back); the count stays.
                      <button type="button" className="section-toggle" aria-expanded={!doneHidden} aria-controls="done-tasks" onClick={toggleDone}>
                        <Icon name="chevronRight" className="section-chevron" />
                        {t(section.label)} <span className="section-count">({section.tasks.length})</span>
                        <span className="section-toggle-hint">{doneHidden ? t('Show') : t('Hide')}</span>
                      </button>
                    ) : (
                      <>
                        {t(section.label)} <span className="section-count">({section.tasks.length})</span>
                      </>
                    )}
                  </h2>
                  <ul
                    className="task-list"
                    id={section.key === 'done' ? 'done-tasks' : undefined}
                    hidden={section.key === 'done' && doneHidden && !changedView}
                    aria-label={t(section.label)}
                  >
                    {section.tasks.map((task) => (
                      <li key={task.moodle_id}>
                        <TaskCard
                          task={task}
                          now={now}
                          onSave={(changes) => saveTask(task.moodle_id, changes)}
                          calendar={calendarFor(task)}
                          drafts={drafts}
                          reminders={remindersFor(task)}
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </section>
          </>
        )}
        {state.status === 'ready' && changedView && changed.hiddenIds.length > 0 && (
          <Suspense fallback={null}>
            <SyncHiddenTasks token={token} ids={changed.hiddenIds} onRestored={restoredFromSync} onUnauthorized={signOut} />
          </Suspense>
        )}
      </main>

      {!compact && <ChatPanel token={token} onUnauthorized={signOut} />}
    </div>
  )
}

/**
 * The search results (US 4.3.1, AB#27): one list, best match first, the searched words marked.
 * While a new search runs the previous results stay, with "Searching…" above them.
 */
function SearchResults({ search, filter, course, filterText, now, saveTask, calendarFor, remindersFor, drafts, onClearFilter }) {
  const { status, query, error } = search
  // The deadline filter (US 4.2.2) and the course filter (US 4.3.2) apply to the results too.
  const filtering = isFiltering(filter, now) || course !== ALL_COURSES
  const found = search.tasks.filter((t) => !inTrash(t)) // US 4.1.6
  const tasks = filterByCourse(filterTasks(found, filter, now), course)
  const hiddenByFilter = found.length - tasks.length
  const firstSearch = status === 'searching' && search.tasks.length === 0
  return (
    <section className="search-results" aria-label={t('Search results')}>
      {status === 'searching' && (
        <p className="status refreshing" role="status" aria-live="polite">{t('Searching…')}</p>
      )}
      {status === 'error' && (
        <div className="status error" role="alert">
          <p>{error}</p>
        </div>
      )}
      {status === 'done' && tasks.length === 0 && hiddenByFilter === 0 && (
        <div className="status empty" role="status" aria-live="polite">
          <h2>{t('No tasks found')}</h2>
          <p dir="auto">
            {t('Nothing matches “{query}”. Try fewer words, or part of a word.', { query })}
          </p>
        </div>
      )}
      {status === 'done' && tasks.length === 0 && hiddenByFilter > 0 && (
        <div className="status empty" role="status" aria-live="polite">
          <h2>{t('No matching tasks {filter}', { filter: filterText })}</h2>
          <p dir="auto">
            {course === ALL_COURSES
              ? plural(hiddenByFilter, '1 task matches “{query}” outside this range.', '{n} tasks match “{query}” outside this range.', { query })
              : plural(hiddenByFilter, '1 task matches “{query}” outside these filters.', '{n} tasks match “{query}” outside these filters.', { query })}
          </p>
          <button type="button" onClick={onClearFilter}>{t('Show all tasks')}</button>
        </div>
      )}
      {!firstSearch && tasks.length > 0 && (
        <>
          <p className="summary" role="status" aria-live="polite">
            {plural(tasks.length, '1 task matches', '{n} tasks match')} “<span dir="auto">{query}</span>”
            {filtering && ` ${filterText}`}
          </p>
          <ul className="task-list" aria-label={t('Matching tasks')}>
            {tasks.map((task) => (
              <li key={task.moodle_id}>
                <TaskCard
                  task={task}
                  now={now}
                  highlight={query}
                  onSave={(changes) => saveTask(task.moodle_id, changes)}
                  calendar={calendarFor(task)}
                  drafts={drafts}
                  reminders={remindersFor(task)}
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
