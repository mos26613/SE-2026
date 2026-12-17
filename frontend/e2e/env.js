// Addresses of the system-test run. Unusual ports, so the run never meets `npm run dev` (5173),
// the backend you started yourself (8000) or Docker (3000).
export const API_PORT = 8765
export const DASHBOARD_PORT = 5199
export const API_URL = `http://127.0.0.1:${API_PORT}`
export const DASHBOARD_URL = `http://127.0.0.1:${DASHBOARD_PORT}`
// Supabase Auth (sign-in) is the one service the run does not reach: e2e/auth.js answers for it.
export const AUTH_URL = 'http://auth.e2e.test'
