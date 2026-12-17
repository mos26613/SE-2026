// Pre-condition of every system test: the student's assignments are in the system. They are sent
// through the real sync endpoint (POST /api/tasks/sync), the way the Chrome extension sends them.
import { API_URL } from './env.js'
import { ALL_TASKS, syncBody } from './test-data.js'

export default async function globalSetup() {
  const response = await fetch(`${API_URL}/api/tasks/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(syncBody()),
  })
  if (!response.ok) throw new Error(`Seeding the test data failed: ${response.status} ${await response.text()}`)
  const result = await response.json()
  if (result.received !== ALL_TASKS.length) throw new Error(`Seeding: expected ${ALL_TASKS.length} tasks, got ${JSON.stringify(result)}`)
}
