// System test: quick questions in the chat without AI (User Story 5.3.5, AB#572).
// Test Case in Azure DevOps: AB#600. Each test.step() below is one step of it.
// The backend of the run has no GEMINI_API_KEY: every answer here comes from the student's tasks alone.
import { expect, test } from '@playwright/test'
import { signIn } from './auth.js'
import { API_URL } from './env.js'
import { TASK } from './test-data.js'

test('TC: quick questions answer from the synced tasks, with no AI (US 5.3.5)', async ({ page, request }) => {
  const chat = page.getByRole('region', { name: 'Study assistant' })
  const conversation = chat.getByRole('list', { name: 'Conversation' })
  const lastAnswer = conversation.locator('.chat-message.assistant').last()
  const lastQuestion = conversation.locator('.chat-message.user').last()

  await test.step('1. The system has no AI: /health says AI is off', async () => {
    const health = await (await request.get(`${API_URL}/health`)).json()
    expect(health.ai).toMatch(/^off/)
  })

  await test.step('2. Sign in and open the study assistant: four quick-question buttons', async () => {
    await signIn(page)
    await page.getByRole('button', { name: 'Open the study assistant' }).click()
    const quick = chat.getByRole('group', { name: 'Quick questions' })
    for (const label of ['Next assignment', 'This week', 'This month', 'Overdue']) {
      await expect(quick.getByRole('button', { name: label })).toBeEnabled()
    }
  })

  await test.step('3. "Next assignment": the task with the soonest deadline that has not passed', async () => {
    const answered = page.waitForResponse((r) => r.url().includes('/api/chat/quick?q=next'))
    await chat.getByRole('button', { name: 'Next assignment' }).click()
    const response = await answered
    expect(response.status()).toBe(200)
    // Not an AI answer: no AI quota header (US 5.1.2), so it does not count toward the daily quota.
    expect(response.headers()['x-ai-requests-remaining']).toBeUndefined()
    await expect(lastQuestion).toContainText("What's my next assignment?")
    await expect(lastAnswer).toContainText('Your next assignment:')
    await expect(lastAnswer).toContainText(TASK.linearHomework.title)
    await expect(lastAnswer.getByText(TASK.linearHomework.course_name, { exact: true })).toBeVisible() // course in bold
  })

  // The buttons are a way to start a chat: they leave after the first message (US 4.1.8).
  const newChat = async () => {
    await expect(chat.getByRole('group', { name: 'Quick questions' })).toHaveCount(0)
    await chat.getByRole('button', { name: 'New chat' }).click()
  }

  await test.step('4. "This week": the 3 tasks due in the next 7 days, soonest first', async () => {
    await newChat()
    await chat.getByRole('button', { name: 'This week' }).click()
    await expect(lastQuestion).toContainText("What's due this week?")
    await expect(lastAnswer).toContainText('3 tasks due in the next 7 days:')
    const items = lastAnswer.getByRole('listitem')
    await expect(items).toHaveCount(3)
    await expect(items.nth(0)).toContainText(TASK.linearHomework.title)
    await expect(items.nth(1)).toContainText(TASK.heapExercise.title)
    await expect(items.nth(2)).toContainText(TASK.hebrewExercise.title)
    await expect(lastAnswer).not.toContainText(TASK.physicsReport.title)
  })

  await test.step('5. "This month": the 4 tasks due in the next 30 days, not the one in 45 days', async () => {
    await newChat()
    await chat.getByRole('button', { name: 'This month' }).click()
    await expect(lastQuestion).toContainText("What's due this month?")
    await expect(lastAnswer).toContainText('4 tasks due in the next 30 days:')
    await expect(lastAnswer).toContainText(TASK.physicsReport.title)
    await expect(lastAnswer).not.toContainText(TASK.probabilityHomework.title)
    await expect(lastAnswer).not.toContainText(TASK.readingNoDeadline.title) // no deadline: never listed
  })

  await test.step('6. "Overdue": the task whose deadline passed, with how long ago', async () => {
    await newChat()
    await chat.getByRole('button', { name: 'Overdue' }).click()
    await expect(lastQuestion).toContainText("What's overdue?")
    await expect(lastAnswer).toContainText('1 task past the deadline:')
    await expect(lastAnswer).toContainText(TASK.calculusQuiz.title)
    await expect(lastAnswer).toContainText('2 days ago')
  })

  await test.step('7. No error is shown and the new chat has only its own question and answer', async () => {
    await expect(chat.getByRole('alert')).toHaveCount(0)
    await expect(conversation.locator('.chat-message.user')).toHaveCount(1)
    await expect(conversation.locator('.chat-message.assistant')).toHaveCount(1)
  })
})
