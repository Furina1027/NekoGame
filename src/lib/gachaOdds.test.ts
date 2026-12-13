import { describe, expect, test } from 'vitest';
import {
  gachaPityRules,
  nextTopDrop,
  personalTopDropRates,
  toOddsDraws,
} from './gachaOdds';

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

describe('nextTopDrop', () => {
  test('保底预估条件于已垫抽数，并耗尽硬保底', () => {
    const rule = gachaPityRules.genshin['角色活动祈愿'];
    const baseline = nextTopDrop(rule, 0)!;
    const nearPity = nextTopDrop(rule, 73)!;
    expect(baseline.remaining).toBe(90);
    expect(baseline.nextTen).toBeCloseTo(1 - 0.994 ** 10, 12);
    expect(nearPity.nextTen).toBeGreaterThan(0.9);
    expect(sum(nearPity.entries.map(([, value]) => value))).toBeCloseTo(1, 12);

    const guarantee = nextTopDrop(rule, 89)!;
    expect(guarantee.entries).toEqual([['第 1 抽', 1]]);
    expect(guarantee.nextTen).toBe(1);
    expect(guarantee.nextPull).toBe(1);
    expect(guarantee.median).toBe(1);
    expect(guarantee.expected).toBe(1);
    expect(nextTopDrop(rule, 90)).toBeNull();
  });

  test('单抽概率与累计概率不同，且后段区间会被拆分', () => {
    const character = gachaPityRules.genshin['角色活动祈愿'];
    const weapon = gachaPityRules.genshin['武器活动祈愿'];

    const forecast = nextTopDrop(character, 79)!;
    expect(forecast.nextPull).toBeCloseTo(0.426, 12);
    expect(forecast.nextTen).toBeGreaterThan(0.9999);
    expect(forecast.nextTen).toBeLessThan(1);
    expect(forecast.curve.at(-1)!.cumulative).toBe(1);

    expect(nextTopDrop(character, 0)!.entries.map(([label]) => label)).toEqual([
      '1–10 抽',
      '11–30 抽',
      '31–50 抽',
      '51–70 抽',
      '71–90 抽',
    ]);
    expect(nextTopDrop(weapon, 0)!.entries.slice(-2).map(([label]) => label)).toEqual([
      '51–70 抽',
      '71–80 抽',
    ]);
    expect(nextTopDrop(weapon, 78)!.nextPull).toBeLessThan(1);
    expect(nextTopDrop(weapon, 79)!.nextPull).toBe(1);
  });

  test('UP 预估会计入「歪一次后重开保底周期」', () => {
    const rule = { base: 0.1, hard: 2 };
    const forecast = nextTopDrop(rule, 1, undefined, 0.5)!;
    expect(forecast.nextPull).toBeCloseTo(0.5, 12);
    expect(forecast.remaining).toBe(3);
    expect(forecast.curve.map((point) => point.firstDrop)).toEqual([0.5, 0.05, 0.45]);
    expect(forecast.curve.at(-1)!.cumulative).toBe(1);
    expect(forecast.median).toBe(1);
    expect(forecast.expected).toBeCloseTo(1.95, 12);
    expect(nextTopDrop(rule, 1, undefined, 1)!.nextPull).toBe(1);

    const event = nextTopDrop(gachaPityRules.genshin['角色活动祈愿'], 70, undefined, 0.55)!;
    expect(event.entries[0][0]).toBe('1–5 抽');
    expect(sum(event.entries.map(([, probability]) => probability))).toBeCloseTo(1, 12);
  });
});

describe('personalTopDropRates', () => {
  test('超过 600 条记录才启用，向官方概率收缩且保留硬保底', () => {
    const rule = gachaPityRules.genshin['角色活动祈愿'];
    const draws = Array.from({ length: 601 }, (_, index) => ({
      rank: index < 12 ? 5 : 3,
      interval: index === 0 ? 1 : index < 12 ? 55 : 2,
    }));
    expect(personalTopDropRates(rule, draws.slice(0, 600), 5)).toBeNull();

    const personal = personalTopDropRates(rule, draws, 5)!;
    expect(personal.cycles).toBe(12);

    const forecast = nextTopDrop(rule, 54, personal.rates)!;
    expect(forecast.nextPull).toBeGreaterThan(0.006);
    expect(forecast.nextPull).toBeLessThan(0.3);
    expect(forecast.curve.at(-1)!.chance).toBe(1);

    // 硬保底那一抽即使被数据覆盖也必须为 1
    const ratesWithInvalidGuarantee = { ...personal.rates, [rule.hard]: 0.5 };
    expect(nextTopDrop(rule, 89, ratesWithInvalidGuarantee)!.nextPull).toBe(1);
  });
});

describe('toOddsDraws', () => {
  test('按「新 → 旧」记录计算同稀有度间隔，最早一条没有起点', () => {
    const records = [5, 3, 5, 3, 5].map((quality_level) => ({ quality_level }));
    expect(toOddsDraws(records)).toEqual([
      { rank: 5, interval: 2 },
      { rank: 3, interval: 2 },
      { rank: 5, interval: 2 },
      { rank: 3, interval: null },
      { rank: 5, interval: null },
    ]);
  });
});
