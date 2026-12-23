import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addDaysIso,
  daysBetweenIso,
  isValidRange,
  monthCalendarCells,
  rangePreset,
  weekDaysOf,
  type RangePresetKey,
} from '../src/lib/date-ranges'

test('calendar presets cross year boundaries and cover inclusive periods', () => {
  const expected: Record<RangePresetKey, [string, string]> = {
    thisWeek: ['2023-12-31', '2024-01-06'],
    lastWeek: ['2023-12-24', '2023-12-30'],
    thisMonth: ['2024-01-01', '2024-01-31'],
    lastMonth: ['2023-12-01', '2023-12-31'],
    thisQuarter: ['2024-01-01', '2024-03-31'],
    lastQuarter: ['2023-10-01', '2023-12-31'],
    thisYear: ['2024-01-01', '2024-12-31'],
    lastYear: ['2023-01-01', '2023-12-31'],
    allTime: ['', ''],
  }
  for (const key of Object.keys(expected) as RangePresetKey[]) {
    const [start, end] = expected[key]
    assert.deepEqual(rangePreset(key, '2024-01-01'), { start, end }, key)
  }
  assert.deepEqual(rangePreset('lastMonth', '2024-03-31'), { start: '2024-02-01', end: '2024-02-29' })
  assert.deepEqual(rangePreset('thisQuarter', '2025-09-30'), { start: '2025-07-01', end: '2025-09-30' })
})

test('Sunday and Monday grids give the same weekdays across a DST transition', () => {
  const week = weekDaysOf('2024-03-10', 1)
  assert.equal(week.length, 7)
  assert.deepEqual(week[0], { iso: '2024-03-04', dayNum: 4, dayIndex: 1 })
  assert.deepEqual(week[6], { iso: '2024-03-10', dayNum: 10, dayIndex: 0 })
  assert.equal(weekDaysOf('2024-03-10')[0].iso, '2024-03-10')
  assert.equal(rangePreset('lastWeek', '2024-03-11', 1).start, week[0].iso)
})

test('calendar fills five or six complete weeks and marks adjacent months', () => {
  const feb = monthCalendarCells('2026-02-12')
  assert.equal(feb.length, 35)
  assert.equal(feb.filter((c) => c.inMonth).length, 28)
  assert.deepEqual(feb.at(-1), { iso: '2026-03-07', dayNum: 7, inMonth: false })
  const aug = monthCalendarCells('2026-08-30', 1)
  assert.equal(aug.length, 42)
  assert.equal(aug[0].iso, '2026-07-27')
  assert.equal(aug.at(-1)?.iso, '2026-09-06')
  assert.equal(aug.filter((c) => c.inMonth).length, 31)
})

test('UTC day differences, real dates, ordering and all-time sentinel', () => {
  assert.equal(addDaysIso('2024-03-01', -1), '2024-02-29')
  assert.equal(daysBetweenIso('2024-03-12', '2024-03-08'), -4)
  assert(isValidRange('', ''))
  assert(isValidRange('2024-02-29', '2024-02-29'))
  for (const [a, b] of [
    ['', '2024-02-01'],
    ['2026-02-29', '2026-03-01'],
    ['2024-12-12', '2024-12-11'],
    ['1', '2'],
  ])
    assert(!isValidRange(a, b))
})
