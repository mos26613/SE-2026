import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import TaskCard from '../components/TaskCard'

describe('TaskCard conflict resolution & inline edit (US 3.3.3)', () => {
  it('allows inline title editing when onUpdateTask is provided', async () => {
    const user = userEvent.setup()
    const onUpdateTask = vi.fn().mockResolvedValue({})
    render(
      <TaskCard
        task={{ moodle_id: 'm-1', title: 'Homework 1', status: 'open' }}
        onUpdateTask={onUpdateTask}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Edit' }))
    const input = screen.getByLabelText('Edit task title')
    await user.clear(input)
    await user.type(input, 'My Homework 1')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(onUpdateTask).toHaveBeenCalledWith('m-1', { title: 'My Homework 1' })
  })

  it('shows conflict banner and calls onResolveConflict for both choices', async () => {
    const user = userEvent.setup()
    const onResolveConflict = vi.fn().mockResolvedValue({})
    render(
      <TaskCard
        task={{
          moodle_id: 'm-2',
          title: 'My Lab',
          status: 'open',
          has_conflict: true,
          conflict_data: { title: 'Moodle Lab' },
        }}
        onResolveConflict={onResolveConflict}
      />,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('Sync conflict: Moodle updated title.')
    await user.click(screen.getByRole('button', { name: 'Keep mine' }))
    expect(onResolveConflict).toHaveBeenCalledWith('m-2', 'keep_local')

    await user.click(screen.getByRole('button', { name: "Use Moodle's" }))
    expect(onResolveConflict).toHaveBeenCalledWith('m-2', 'use_moodle')
  })
})
