import { Suspense, lazy, useEffect, useState } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { supabase } from './supabase'
import { useLanguage } from './i18n'
import DashboardPage from './pages/DashboardPage'
import LoginPage from './pages/LoginPage'
import { useCompact } from './compact/useCompact'

// Loaded when first opened, so the dashboard's own bundle stays small (US 4.1.2): only the dashboard
// and the login page, the two a student lands on, are in the first download.
const AppealPage = lazy(() => import('./pages/AppealPage'))
// The Calendar page with its tabs (US 4.3.5): the semester calendar, Google Calendar and Export.
const CalendarHubPage = lazy(() => import('./pages/CalendarHubPage'))
const GoogleCallbackPage = lazy(() => import('./pages/GoogleCallbackPage'))
const RedactionPage = lazy(() => import('./pages/RedactionPage'))
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'))
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage'))
const SignupPage = lazy(() => import('./pages/SignupPage'))
const TrashPage = lazy(() => import('./pages/TrashPage'))

// The menu bar of the phone and tablet layout (US 4.1.7); main.jsx starts its download on those screens.
const CompactShell = lazy(() => import('./compact/CompactShell'))

function Later({ children }) {
  return <Suspense fallback={null}>{children}</Suspense>
}

function useSession() {
  const [session, setSession] = useState(undefined) // undefined = still checking
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = supabase.auth.onAuthStateChange((_event, newSession) => setSession(newSession))
    return () => data.subscription.unsubscribe()
  }, [])
  return session
}

export default function App() {
  const session = useSession()
  useLanguage() // a new language (Bug AB#626) renders every page again, in it
  const compact = useCompact()
  if (session === undefined) return null // avoid flashing the login page while checking

  return (
    <>
      <Routes>
        <Route path="/login" element={session ? <Navigate to="/" replace /> : <LoginPage />} />
        {/* Sign-up (US 1.1.5): a signed-in student has an account already. */}
        <Route path="/signup" element={session ? <Navigate to="/" replace /> : <Later><SignupPage /></Later>} />
        {/* Password reset (US 1.1.3): open to everyone. The email link signs the student in with a recovery session. */}
        <Route path="/forgot-password" element={<Later><ForgotPasswordPage /></Later>} />
        <Route path="/reset-password" element={<Later><ResetPasswordPage /></Later>} />
        <Route
          path="/"
          element={session ? <DashboardPage token={session.access_token} /> : <Navigate to="/login" replace />}
        />
        <Route path="/redact" element={session ? <Later><RedactionPage /></Later> : <Navigate to="/login" replace />} />
        <Route
          path="/appeal"
          element={session ? <Later><AppealPage token={session.access_token} /></Later> : <Navigate to="/login" replace />}
        />
        {/* The trash (US 4.1.6, AB#639): tasks the student moved off the dashboard */}
        <Route path="/trash" element={session ? <Later><TrashPage token={session.access_token} /></Later> : <Navigate to="/login" replace />} />
        {/* Calendar (US 4.3.5, AB#607): the semester calendar (US 4.3.3), and the Google Calendar and Export tabs (?tab=) */}
        <Route
          path="/calendar"
          element={session ? <Later><CalendarHubPage token={session.access_token} /></Later> : <Navigate to="/login" replace />}
        />
        {/* Google account (US 4.4.1, AB#31): the Calendar page's Google tab. Google's sign-in returns here. */}
        <Route
          path="/google"
          element={session ? <Later><CalendarHubPage token={session.access_token} tab="google" /></Later> : <Navigate to="/login" replace />}
        />
        {/* Many deadlines at once (US 4.4.3, AB#454), on the Google tab */}
        <Route
          path="/google/export"
          element={session ? <Later><CalendarHubPage token={session.access_token} tab="google" googleView="export" /></Later> : <Navigate to="/login" replace />}
        />
        {/* Open without a session too: the page itself asks the student to sign in (Google's code is single-use). */}
        <Route
          path="/google/callback"
          element={<Later><GoogleCallbackPage token={session?.access_token ?? null} /></Later>}
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      {session && compact && <Later><CompactShell token={session.access_token} /></Later>}
    </>
  )
}
