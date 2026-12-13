import { describe, expect, test } from 'vitest';
import { buildActivity, resolveActivityRange } from './gameActivity';

describe('resolveActivityRange', () => {
  const today = '2026-12-08';

  test('预设天数直接以今天为终点', () => {
    expect(resolveActivityRange(30, today)).toEqual({ end: today, period: 30 });
    expect(resolveActivityRange(7, today)).toEqual({ end: today, period: 7 });
  });

  test('自定义区间包含首尾两天', () => {
    expect(resolveActivityRange({ start: '2024-02-28', end: '2024-03-01' }, today)).toEqual({
      end: '2024-03-01',
      period: 3,
    });
  });

  test('拒绝非法日期、未来日期、倒序区间和超长区间', () => {
    expect(() => resolveActivityRange({ start: '2026-02-29', end: today }, today)).toThrow();
    expect(() => resolveActivityRange({ start: today, end: '2026-12-09' }, today)).toThrow();
    expect(() => resolveActivityRange({ start: today, end: '2026-12-07' }, today)).toThrow();
    expect(() => resolveActivityRange({ start: '2010-01-01', end: today }, today)).toThrow();
    expect(() => resolveActivityRange({}, today)).toThrow();
  });
});

describe('buildActivity', () => {
  const today = '2026-12-08';

  test('按自然日聚合、统计连击与最长单次，并区分区间外历史', () => {
    const rows = [
      { id: 1, start_time: '2026-12-08 09:00:00', end_time: '2026-12-08 10:00:00', duration: 3600 },
      { id: 2, start_time: '2026-12-08 20:00:00', end_time: '2026-12-08 20:30:00', duration: 1800 },
      { id: 3, start_time: '2026-12-07 12:00:00', end_time: '2026-12-07 13:00:00', duration: 3600 },
      { id: 4, start_time: '2026-12-05 12:00:00', end_time: '2026-12-05 12:10:00', duration: 600 },
      // 区间之前
      { id: 5, start_time: '2026-11-01 12:00:00', end_time: '2026-11-01 13:00:00', duration: 7200 },
      // 非法时长忽略
      { id: 6, start_time: '2026-12-08 21:00:00', end_time: '2026-12-08 21:00:10', duration: 0 },
    ];
    const activity = buildActivity(rows, today, 7);
    expect(activity.dates).toHaveLength(7);
    expect(activity.dates[0]).toBe('2026-12-02');
    expect(activity.dates.at(-1)).toBe(today);
    expect(activity.values.at(-1)).toBe(5400);
    expect(activity.seconds).toBe(9600);
    expect(activity.previousSeconds).toBe(7200);
    expect(activity.activeDays).toBe(3);
    expect(activity.longestStreak).toBe(2); // 12-07、12-08 连续两天
    expect(activity.longestSession).toBe(3600);
    expect(activity.sessions.map((row) => row.id)).toEqual([1, 2, 3, 4]);
    expect(activity.sessions[0].date).toBe('2026-12-08');
  });

  test('空记录返回完整的空区间', () => {
    const activity = buildActivity([], today, 30);
    expect(activity.dates).toHaveLength(30);
    expect(activity.values.every((value) => value === 0)).toBe(true);
    expect(activity).toMatchObject({ seconds: 0, previousSeconds: 0, activeDays: 0, longestStreak: 0, longestSession: 0 });
    expect(activity.sessions).toEqual([]);
  });
});
