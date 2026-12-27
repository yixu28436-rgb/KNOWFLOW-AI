/**
 * Unit tests for the SM-2-style review scheduler and streak calculation.
 */
import { describe, expect, it } from 'vitest'
import { computeStreakDays, scheduleReview } from '../../src/services/review.ts'

const NOW = new Date('2026-12-27T00:00:00.000Z')
const DAY = 86_400_000

describe('SM-2-style scheduler', () => {
  it('Again resets repetitions, increments lapses, lowers ease and re-queues in 10 minutes', () => {
    const result = scheduleReview({ intervalDays: 6, repetitions: 2, lapses: 0, easeFactor: 2.5 }, 1, NOW)
    expect(result.repetitions).toBe(0)
    expect(result.lapses).toBe(1)
    expect(result.intervalDays).toBe(0)
    expect(result.easeFactor).toBe(2.3)
    expect(result.dueAt.getTime() - NOW.getTime()).toBe(10 * 60 * 1000)
  })

  it('Good follows 1 day, 6 days, then interval * ease', () => {
    const first = scheduleReview({ intervalDays: 0, repetitions: 0, lapses: 0, easeFactor: 2.5 }, 3, NOW)
    expect(first).toMatchObject({ repetitions: 1, intervalDays: 1, easeFactor: 2.5 })
    expect(first.dueAt.getTime()).toBe(NOW.getTime() + DAY)
    const second = scheduleReview(first, 3, NOW)
    expect(second).toMatchObject({ repetitions: 2, intervalDays: 6 })
    const third = scheduleReview(second, 3, NOW)
    expect(third).toMatchObject({ repetitions: 3, intervalDays: 15 })
    expect(third.dueAt.getTime()).toBe(NOW.getTime() + 15 * DAY)
  })

  it('Hard shortens the interval and lowers ease; Easy lengthens and raises ease with bounds', () => {
    const hard = scheduleReview({ intervalDays: 10, repetitions: 3, lapses: 0, easeFactor: 2.5 }, 2, NOW)
    expect(hard.intervalDays).toBe(12)
    expect(hard.easeFactor).toBe(2.35)
    const easy = scheduleReview({ intervalDays: 10, repetitions: 3, lapses: 0, easeFactor: 3.0 }, 4, NOW)
    expect(easy.easeFactor).toBe(3.0)
    expect(easy.intervalDays).toBe(39)
    const easyFirst = scheduleReview({ intervalDays: 0, repetitions: 0, lapses: 0, easeFactor: 2.5 }, 4, NOW)
    expect(easyFirst.intervalDays).toBe(4)
    // Ease never drops below 1.3.
    let state = { intervalDays: 0, repetitions: 0, lapses: 0, easeFactor: 1.4 }
    for (let i = 0; i < 5; i += 1) state = scheduleReview(state, 1, NOW)
    expect(state.easeFactor).toBe(1.3)
    expect(state.lapses).toBe(5)
  })

  it('Good after a lapse restarts at 1 day; intervals are integers', () => {
    const lapsed = scheduleReview({ intervalDays: 15, repetitions: 3, lapses: 0, easeFactor: 2.5 }, 1, NOW)
    const relearned = scheduleReview(lapsed, 3, NOW)
    expect(relearned.repetitions).toBe(1)
    expect(relearned.intervalDays).toBe(1)
    expect(Number.isInteger(relearned.intervalDays)).toBe(true)
  })
})

describe('review streak', () => {
  it('counts consecutive days ending today or yesterday', () => {
    expect(computeStreakDays([], '2026-12-27')).toBe(0)
    expect(computeStreakDays(['2026-12-27', '2026-12-26', '2026-12-25'], '2026-12-27')).toBe(3)
    // No review today yet, but reviewed yesterday and before: streak still counts.
    expect(computeStreakDays(['2026-12-26', '2026-12-25'], '2026-12-27')).toBe(2)
    // Gap breaks the streak.
    expect(computeStreakDays(['2026-12-27', '2026-12-25'], '2026-12-27')).toBe(1)
    expect(computeStreakDays(['2026-12-25'], '2026-12-27')).toBe(0)
    // Month boundary.
    expect(computeStreakDays(['2027-01-01', '2026-12-31', '2026-12-30'], '2027-01-01')).toBe(3)
  })
})
