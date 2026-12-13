/**
 * 抽卡出货预估模型（移植自上游 NekoGame 的 gachaOdds.js，已适配本仓库的卡池命名）。
 *
 * 纯函数实现：给定保底规则和当前垫抽数，算出下一次最高稀有度出货的
 * 单抽概率、累计概率曲线、期望与中位数。所有概率都是「条件概率」：
 * 假定此前还没出过目标稀有度。
 */

/** 保底规则：基础概率、硬保底抽数、软保底起点与每抽增幅 */
export interface PityRule {
  base: number;
  hard: number;
  soft?: number;
  increase?: number;
  /** 只生效一次的池子（新手池等） */
  once?: boolean;
}

/** UP 机制：命中最高稀有度时是 UP 的概率 */
export interface FeaturedRule {
  chance: number;
  once?: boolean;
  /** 保底细节未知，只能按常规规则估算 */
  unknown?: boolean;
  note?: string;
}

export type OddsGame = 'genshin' | 'starRail' | 'zzz' | 'miliastra';

/** 参与统计的一条抽卡：稀有度 + 距上一次同稀有度的抽数 */
export interface OddsDraw {
  rank: number;
  /** 最早一条记录无法确定起点，为 null */
  interval: number | null;
}

export interface PersonalRates {
  /** 下标为抽数（1..hard），undefined 表示该抽沿用官方概率 */
  rates: (number | undefined)[];
  /** 完整的出货间隔数量 */
  cycles: number;
}

export interface OddsPoint {
  /** 该抽出货的概率（条件于此前未出货） */
  chance: number;
  /** 首次出货恰好落在该抽的概率 */
  firstDrop: number;
  /** 截至该抽至少出货一次的概率 */
  cumulative: number;
}

export interface OddsForecast {
  /** 抽数区间与对应概率，如 ['1–10 抽', .05] */
  entries: [string, number][];
  /** 最迟第几抽出货（含 UP 时可能跨两个保底周期） */
  remaining: number;
  curve: OddsPoint[];
  /** 累计概率达到 50% 的抽数 */
  median: number;
  /** 期望抽数 */
  expected: number;
  nextPull: number;
  nextTen: number;
}

const character: PityRule = { base: 0.006, hard: 90, soft: 74, increase: 0.06 };
const genshinWeapon: PityRule = { base: 0.007, hard: 80, soft: 63, increase: 0.07 };
const railWeapon: PityRule = { base: 0.008, hard: 80, soft: 66, increase: 0.07 };
const frequency: PityRule = { base: 0.01, hard: 80, soft: 65, increase: 0.06 };
const ode: PityRule = { base: 0.006, hard: 70 };

export const gachaPityRules: Record<OddsGame, Record<string, PityRule>> = {
  genshin: {
    角色活动祈愿: character,
    常驻祈愿: character,
    集录祈愿: character,
    武器活动祈愿: genshinWeapon,
  },
  starRail: {
    角色活动跃迁: character,
    角色联动跃迁: character,
    常驻跃迁: character,
    光锥活动跃迁: railWeapon,
    光锥联动跃迁: railWeapon,
    新手跃迁: { base: 0.006, hard: 50, once: true },
  },
  zzz: {
    独家频段: character,
    独家重映: character,
    常驻频段: character,
    音擎频段: frequency,
    音擎回响: frequency,
    邦布频段: frequency,
  },
  miliastra: {
    常驻颂愿: ode,
    活动颂愿: ode,
  },
};

export const gachaFeaturedRules: Record<OddsGame, Record<string, FeaturedRule>> = {
  genshin: {
    角色活动祈愿: { chance: 0.55, note: '未触发大保底时按含捕获明光的综合概率估算。' },
    武器活动祈愿: { chance: 0.75, note: '任一当期 UP 武器，未计入神铸定轨。' },
    集录祈愿: { chance: 0.5, unknown: true, note: '按当期定轨命定值为零估算，抽歪后下次五星必中。' },
  },
  starRail: {
    角色活动跃迁: { chance: 0.5 },
    角色联动跃迁: { chance: 0.5 },
    光锥活动跃迁: { chance: 0.75 },
    光锥联动跃迁: { chance: 0.75 },
  },
  zzz: {
    独家频段: { chance: 0.5 },
    音擎频段: { chance: 0.75 },
    邦布频段: { chance: 1 },
    独家重映: { chance: 0.5, unknown: true, note: '按常规保底估算，未计入当期首次 S 级福利保底。' },
    音擎回响: { chance: 0.75, unknown: true, note: '按常规保底估算，未计入当期首次 S 级福利保底。' },
  },
  miliastra: {
    活动颂愿: { chance: 1 },
  },
};

/** 记录数超过这个阈值才用个人历史间隔微调概率 */
export const PERSONAL_ODDS_THRESHOLD = 600;

const SOFT_PITY_CEILING = 0.99;

/** 第 pull 抽（从 1 开始）的官方出货概率 */
export function nextDropRate(rule: PityRule, pull: number): number {
  if (pull === rule.hard) return 1;
  const increase = rule.soft ? Math.max(0, pull - rule.soft + 1) * (rule.increase ?? 0) : 0;
  // 只有公布的硬保底视为必然
  return Math.min(SOFT_PITY_CEILING, rule.base + increase);
}

/**
 * 用个人历史间隔微调概率：以官方概率为先验（权重 40），
 * 观察到的出货分布越多越向实际数据靠拢，硬保底永远保留。
 */
export function personalTopDropRates(
  rule: PityRule,
  draws: readonly OddsDraw[],
  topRank: number,
): PersonalRates | null {
  if (draws.length <= PERSONAL_ODDS_THRESHOLD) return null;

  const risk = new Array<number>(rule.hard + 1).fill(0);
  const drops = new Array<number>(rule.hard + 1).fill(0);
  let cycles = 0;
  for (const draw of draws) {
    // 第一条记录没有起点，只统计完整区间
    if (
      draw.rank !== topRank ||
      draw.interval === null ||
      !Number.isInteger(draw.interval) ||
      draw.interval < 1 ||
      draw.interval > rule.hard
    ) {
      continue;
    }
    risk[1]++;
    if (draw.interval < rule.hard) risk[draw.interval + 1]--;
    drops[draw.interval]++;
    cycles++;
  }
  if (!cycles) return null;

  // 当前还在垫的这一轮是「删失观察」：只知道至少抽了这么久
  const ongoing = draws.findIndex((draw) => draw.rank === topRank);
  if (ongoing > 0 && ongoing < rule.hard) {
    risk[1]++;
    risk[ongoing + 1]--;
  }

  let exposure = 0;
  const priorWeight = 40;
  const rates = risk.map((change, pull) => {
    exposure += change;
    if (!pull || pull === rule.hard || !exposure) return undefined;
    const reference = nextDropRate(rule, pull);
    return Math.min(SOFT_PITY_CEILING, (priorWeight * reference + drops[pull]) / (priorWeight + exposure));
  });
  return { rates, cycles };
}

/**
 * 计算下一次最高稀有度出货的完整分布。
 * featuredChance < 1 时把「歪了之后下一轮必中」的两次保底分布卷积起来。
 */
export function nextTopDrop(
  rule: PityRule,
  pity: number,
  personalRates?: (number | undefined)[],
  featuredChance = 1,
): OddsForecast | null {
  if (!Number.isInteger(pity) || pity < 0 || pity >= rule.hard) return null;
  const remaining = rule.hard - pity;

  function rarityDrops(startPity: number): OddsPoint[] {
    let survival = 1;
    return Array.from({ length: rule.hard - startPity }, (_, index) => {
      const pull = startPity + index + 1;
      const chance = pull === rule.hard ? 1 : personalRates?.[pull] ?? nextDropRate(rule, pull);
      const firstDrop = survival * chance;
      survival *= 1 - chance;
      return { chance, firstDrop, cumulative: 1 - survival };
    });
  }

  let curve = rarityDrops(pity);
  if (featuredChance < 1) {
    // 歪了会重置稀有度保底，下一轮必中 UP
    const guaranteed = rarityDrops(0);
    const distribution = new Array<number>(remaining + rule.hard).fill(0);
    curve.forEach((point, index) => {
      distribution[index] += point.firstDrop * featuredChance;
      guaranteed.forEach((second, secondIndex) => {
        distribution[index + secondIndex + 1] += point.firstDrop * (1 - featuredChance) * second.firstDrop;
      });
    });
    // 从尾部反推，避免小概率在相减时被抹掉
    let tail = 0;
    curve = distribution.map(() => ({ chance: 0, firstDrop: 0, cumulative: 0 }));
    for (let index = distribution.length - 1; index >= 0; index--) {
      const firstDrop = distribution[index];
      const cumulative = tail ? Math.min(1 - Number.EPSILON, Math.max(0, 1 - tail)) : 1;
      tail += firstDrop;
      curve[index] = { chance: tail ? firstDrop / tail : 0, firstDrop, cumulative };
    }
  }

  const horizon = curve.length;
  const cutoffs =
    remaining <= 30
      ? [5, 10, remaining, remaining + 20, remaining + 50]
      : [10, 30, 50, 70, rule.hard, rule.hard + 40];
  const maxima = [...new Set(cutoffs.filter((limit) => limit > 0 && limit < horizon))].sort((a, b) => a - b);
  maxima.push(horizon);
  let previous = 0;
  const entries = maxima.map((limit): [string, number] => {
    const label = previous + 1 === limit ? `第 ${limit} 抽` : `${previous + 1}–${limit} 抽`;
    const probability = curve.slice(previous, limit).reduce((sum, point) => sum + point.firstDrop, 0);
    previous = limit;
    return [label, probability];
  });

  return {
    entries,
    remaining: horizon,
    curve,
    median: curve.findIndex((point) => point.cumulative >= 0.5) + 1,
    expected: curve.reduce((sum, point, index) => sum + (index + 1) * point.firstDrop, 0),
    nextPull: curve[0].chance,
    nextTen: curve[Math.min(10, horizon) - 1].cumulative,
  };
}

/**
 * 把「新 → 旧」的记录数组转成模型需要的 draw 列表：
 * 单趟倒序扫描，算出每条记录距上一次同稀有度的抽数。
 */
export function toOddsDraws(records: readonly { quality_level: number }[]): OddsDraw[] {
  const intervals = new Array<number | null>(records.length).fill(null);
  const lastSeen = new Map<number, number>();
  for (let i = records.length - 1; i >= 0; i--) {
    const rank = records[i].quality_level;
    const previous = lastSeen.get(rank);
    intervals[i] = previous === undefined ? null : previous - i;
    lastSeen.set(rank, i);
  }
  return records.map((record, i) => ({ rank: record.quality_level, interval: intervals[i] }));
}
