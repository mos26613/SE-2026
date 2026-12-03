import { Suspense, lazy, useEffect, useState } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { supabase } from './supabase'
import DashboardPage from './pages/DashboardPage'
import ForgotPasswordPage from './pages/ForgotPasswordPage'
import LoginPage from './pages/LoginPage'
import RedactionPage from './pages/RedactionPage'
import ResetPasswordPage from './pages/ResetPasswordPage'

// Loaded when first opened, so the dashboard's own bundle stays small.
const AppealPage = lazy(() => import('./pages/AppealPage'))
const CalendarPage = lazy(() => import('./pages/CalendarPage'))
const GoogleCalendarPage = lazy(() => import('./pages/GoogleCalendarPage'))
const GoogleCallbackPage = lazy(() => import('./pages/GoogleCallbackPage'))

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
  if (session === undefined) return null // avoid flashing the login page while checking

  return (
    <Routes>
      <Route path="/login" element={session ? <Navigate to="/" replace /> : <LoginPage />} />
      {/* Password reset (US 1.1.3): open to everyone. The email link signs the student in with a recovery session. */}
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route
        path="/"
        element={session ? <DashboardPage token={session.access_token} /> : <Navigate to="/login" replace />}
      />
      <Route path="/redact" element={session ? <RedactionPage /> : <Navigate to="/login" replace />} />
      <Route
        path="/appeal"
        element={
          session ? (
            <Suspense fallback={null}>
              <AppealPage token={session.access_token} />
            </Suspense>
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />
      {/* Semester calendar (US 4.3.3, AB#29) */}
      <Route
        path="/calendar"
        element={
          session ? (
            <Suspense fallback={null}>
              <CalendarPage token={session.access_token} />
            </Suspense>
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />
      {/* Google account (US 4.4.1, AB#31) */}
      <Route
        path="/google"
        element={
          session ? (
            <Suspense fallback={null}>
              <GoogleCalendarPage token={session.access_token} />
            </Suspense>
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />
      {/* Open without a session too: the page itself asks the student to sign in (Google's code is single-use). */}
      <Route
        path="/google/callback"
        element={
          <Suspense fallback={null}>
            <GoogleCallbackPage token={session?.access_token ?? null} />
          </Suspense>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
