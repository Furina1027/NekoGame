import { describe, expect, test } from 'vitest';
import {
  annotateDraws,
  calculateDrawsBetween,
  calculateLastDraws,
  calculateMostDraws,
  calculateNoDeviationRate,
  calculateUpAverage,
  getRating,
  groupByDate,
  isCommonItem,
  type GachaRecord,
} from './gacha';

let nextId = 0;
/** records 一律按「新 → 旧」传入，与 IPC 返回顺序一致 */
function rec(
  quality_level: number,
  options: Partial<GachaRecord> = {},
): GachaRecord {
  nextId++;
  return {
    id: String(nextId),
    uid: '100000001',
    card_pool_type: '角色活动祈愿',
    item_id: '',
    count: 1,
    timestamp: '2026-01-01 00:00:00',
    name: `${quality_level}星`,
    lang: 'zh-cn',
    item_type: '',
    quality_level,
    ...options,
  };
}

describe('抽数统计', () => {
  test('calculateLastDraws 返回距最近一次目标稀有度的抽数', () => {
    expect(calculateLastDraws([rec(3), rec(5), rec(3), rec(3)], 5)).toBe(1);
    expect(calculateLastDraws([rec(3), rec(3)], 5)).toBe(2);
    expect(calculateLastDraws([], 5)).toBe(0);
  });

  test('平均/最非/最欧都按相邻两次出货的间隔计算', () => {
    // 下标：0=五星，3=五星；间隔 3 和 2
    const records = [rec(5), rec(3), rec(3), rec(5), rec(3)];
    expect(calculateDrawsBetween(records, 5, '无')).toBe(2.5);
    expect(calculateMostDraws(records, 5, '无')).toEqual({ maxDraws: 3, minDraws: 2 });
    expect(calculateDrawsBetween([rec(3)], 5, '无')).toBe('无');
  });

  test('平均 UP 抽数只统计活动池里非歪的五星', () => {
    const records = [
      rec(5, { name: 'UP角色' }),
      rec(3),
      rec(5, { name: '常驻角色' }),
      rec(3),
      rec(5, { name: 'UP角色' }),
    ];
    // 两个 UP 的下标 0 和 4：第一个间隔到下一个 UP 为 4，最后一个到末尾为 1
    expect(calculateUpAverage(records, ['常驻角色'], 5, ['角色活动祈愿'])).toBe(2.5);
    expect(calculateUpAverage([rec(3)], [], 5, ['角色活动祈愿'])).toBe('还没抽出UP');
  });

  test('不歪概率 = UP 之后紧跟 UP 的比例', () => {
    const records = [
      rec(5, { name: 'UP角色' }),
      rec(5, { name: '常驻角色' }),
      rec(5, { name: 'UP角色' }),
    ];
    // 新 → 旧：UP(最新), 常驻, UP(最早)
    // 最新 UP 的「上一次五星」是常驻 → 不算；最早 UP 没有更早记录 → 算
    expect(calculateNoDeviationRate(records, ['常驻角色'], 5)).toBe('50.00%');
    expect(calculateNoDeviationRate([rec(3)], [], 5)).toBe('无数据');
    expect(calculateNoDeviationRate([rec(5, { name: '常驻角色' })], ['常驻角色'], 5)).toBe('还没抽出UP');
  });
});

describe('常驻判定', () => {
  test('字符串常驻永久生效，对象常驻从加入时间起生效', () => {
    expect(isCommonItem('常驻A', '2026-01-01 00:00:00', ['常驻A'])).toBe(true);
    const withTime = [{ name: '常驻B', addedTime: '2026-06-01 00:00:00' }];
    expect(isCommonItem('常驻B', '2026-05-31 23:59:59', withTime)).toBe(false);
    expect(isCommonItem('常驻B', '2026-06-01 00:00:00', withTime)).toBe(true);
    expect(isCommonItem('UP', '2026-01-01 00:00:00', withTime)).toBe(false);
  });
});

describe('评级与标注', () => {
  test('有 UP 平均值时按 UP 表评级，否则按普通表', () => {
    expect(getRating(10, null)).toBe('万里挑一至尊欧皇'); // 无 UP：<=15
    expect(getRating(70, null)).toBe('薛定谔的非酋');
    expect(getRating(10, 15)).toBe('万里挑一至臻欧皇'); // UP：<=20
    expect(getRating('无数据', null)).toBe('无数据');
  });

  test('annotateDraws 补上抽数与歪/不歪标记', () => {
    const records = [
      rec(5, { name: 'UP角色' }),
      rec(3),
      rec(5, { name: '常驻角色' }),
    ];
    const annotated = annotateDraws(records, 5, 4, ['常驻角色'], ['角色活动祈愿']);
    expect(annotated[0]).toMatchObject({ draws: 2, offBanner: false });
    expect(annotated[1]).toMatchObject({ draws: null });
    expect(annotated[2]).toMatchObject({ draws: 1, offBanner: true });
  });

  test('groupByDate 按时间戳的自然日分组并保持新 → 旧顺序', () => {
    const groups = groupByDate([
      rec(3, { timestamp: '2026-02-02 10:00:00' }),
      rec(3, { timestamp: '2026-02-02 09:00:00' }),
      rec(3, { timestamp: '2026-02-01 23:00:00' }),
    ]);
    expect(groups.map(([date, rows]) => [date, rows.length])).toEqual([
      ['2026-02-02', 2],
      ['2026-02-01', 1],
    ]);
  });
});
