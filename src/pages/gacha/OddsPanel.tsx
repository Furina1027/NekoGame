import { useEffect, useMemo, useState } from 'react';
import type { ChartOptions } from 'chart.js';
import { Chart } from '@/components/chart/Chart';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useTheme } from '@/hooks/useTheme';
import { calculateLastDraws, type GachaRecord } from '@/lib/gacha';
import {
  gachaFeaturedRules,
  gachaPityRules,
  nextTopDrop,
  personalTopDropRates,
  toOddsDraws,
  type OddsGame,
} from '@/lib/gachaOdds';
import { resolveCssColor } from '@/lib/chart-color';
import type { GachaGameConfig, GameId, PoolRule } from './config';

const ODDS_GAME: Record<GameId, OddsGame> = {
  genshin: 'genshin',
  starrail: 'starRail',
  zzz: 'zzz',
  miliastra: 'miliastra',
};

function percent(value: number): string {
  if (value === 1) return '100%';
  if (value >= 0.9995) return '≈100%';
  return `${(value * 100).toFixed(1)}%`;
}

interface OddsPanelProps {
  config: GachaGameConfig;
  rule: PoolRule;
  records: GachaRecord[];
}

/** 出货预估：官方保底模型 + 可选的 UP 机制与个人历史间隔微调 */
export function OddsPanel({ config, rule, records }: OddsPanelProps) {
  const game = ODDS_GAME[config.id];
  const odds = gachaPityRules[game]?.[rule.name];
  const featured = gachaFeaturedRules[game]?.[rule.name];
  const { colors } = useTheme();

  const recordedPity = useMemo(() => calculateLastDraws(records, rule.top), [records, rule.top]);
  const maxPity = (odds?.hard ?? 90) - 1;
  const [pity, setPity] = useState(() => Math.min(recordedPity, maxPity));
  const [useFeatured, setUseFeatured] = useState(false);
  const [usePersonal, setUsePersonal] = useState(false);

  // 刷新记录或切换卡池后，垫抽数回到记录里的实际情况
  useEffect(() => {
    setPity(Math.min(calculateLastDraws(records, rule.top), maxPity));
  }, [records, rule.top, maxPity]);

  const personal = useMemo(
    () => (odds ? personalTopDropRates(odds, toOddsDraws(records), rule.top) : null),
    [odds, records, rule.top],
  );

  const result = useMemo(
    () =>
      odds
        ? nextTopDrop(
            odds,
            pity,
            usePersonal ? personal?.rates : undefined,
            useFeatured && featured ? featured.chance : 1,
          )
        : null,
    [odds, pity, usePersonal, personal, useFeatured, featured],
  );

  const accent = resolveCssColor(config.accent.replace(/^var\((--[^)]+)\)$/, '$1'), colors.series[0]);

  const chartData = useMemo(
    () => ({
      labels: result?.curve.map((_, index) => `+${index + 1}`) ?? [],
      datasets: [
        {
          label: '当抽出货',
          data: result?.curve.map((point) => point.chance * 100) ?? [],
          borderColor: accent,
          backgroundColor: accent,
          pointRadius: 0,
          borderWidth: 2,
          tension: 0.3,
        },
        {
          label: '累计至少一个',
          data: result?.curve.map((point) => point.cumulative * 100) ?? [],
          borderColor: colors.series[2],
          backgroundColor: colors.series[2],
          pointRadius: 0,
          borderWidth: 2,
          borderDash: [6, 4],
          tension: 0.3,
        },
      ],
    }),
    [result, accent, colors.series],
  );

  const chartOptions = useMemo<ChartOptions<'line'>>(
    () => ({
      interaction: { intersect: false, mode: 'index' },
      scales: {
        x: {
          grid: { color: colors.grid },
          ticks: { color: colors.muted, maxTicksLimit: 12 },
        },
        y: {
          min: 0,
          max: 100,
          grid: { color: colors.grid },
          ticks: { color: colors.muted, callback: (value) => `${value}%` },
        },
      },
      plugins: {
        legend: { labels: { color: colors.text, boxWidth: 12 } },
      },
    }),
    [colors],
  );

  if (!odds) {
    return <p className="text-sm text-muted-foreground">暂未确认这个卡池适用的保底规则。</p>;
  }

  const remaining = result
    ? useFeatured && featured
      ? `最迟 ${result.remaining} 抽出 UP`
      : `距硬保底 ${result.remaining} 抽`
    : '';
  const segments = result?.entries ?? [];

  return (
    <div className="flex flex-col gap-4 pt-1">
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={`odds-pity-${rule.name}`}>已垫抽数</Label>
          <Input
            id={`odds-pity-${rule.name}`}
            type="number"
            min={0}
            max={maxPity}
            step={1}
            value={pity}
            className="w-28"
            onChange={(event) => {
              const next = Number(event.target.value);
              if (Number.isNaN(next)) return setPity(0);
              setPity(Math.max(0, Math.min(maxPity, Math.floor(next))));
            }}
          />
        </div>
        <p className="pb-1.5 text-xs text-muted-foreground">{remaining}</p>
        <div className="ml-auto flex flex-wrap items-center gap-4 pb-1">
          {featured && (
            <label className="flex items-center gap-2 text-xs">
              <Switch checked={useFeatured} onCheckedChange={setUseFeatured} />
              预估 UP 出货
            </label>
          )}
          {personal && (
            <label className="flex items-center gap-2 text-xs">
              <Switch checked={usePersonal} onCheckedChange={setUsePersonal} />
              按我的记录微调
            </label>
          )}
        </div>
      </div>

      {personal && usePersonal && (
        <p className="text-[11px] text-muted-foreground">
          {personal.cycles} 个完整出货间隔 · 保留游戏硬保底
        </p>
      )}
      {featured && useFeatured && featured.note && (
        <p className="text-[11px] text-muted-foreground">{featured.note}</p>
      )}

      {result ? (
        <>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label={`下一抽${useFeatured && featured ? ' UP' : ''}`} value={percent(result.nextPull)} />
            <Metric label="未来 10 抽内" value={percent(result.nextTen)} />
            <Metric label={`${useFeatured && featured ? 'UP ' : ''}期望`} value={`还需 ${result.expected.toFixed(1)} 抽`} />
            <Metric label="50% 概率" value={`${result.median} 抽内`} />
          </div>

          <div className="flex h-2 overflow-hidden rounded-full" role="img" aria-label="未来抽数区间概率">
            {segments.map(([label, probability], index) => (
              <span
                key={label}
                title={`${label} · ${percent(probability)}`}
                style={{
                  width: `${probability * 100}%`,
                  background: colors.series[(index + 1) % colors.series.length],
                }}
              />
            ))}
          </div>
          <div className="tabular-nums flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            {segments.map(([label, probability], index) => (
              <span key={label} className="flex items-center gap-1">
                <i
                  className="inline-block size-2 rounded-full"
                  style={{ background: colors.series[(index + 1) % colors.series.length] }}
                />
                {label} · {percent(probability)}
              </span>
            ))}
          </div>

          <Chart type="line" data={chartData} options={chartOptions} height={200} ariaLabel="未来出货概率曲线" />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">垫抽数无效，请重新填写。</p>
      )}

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        基础概率 {percent(odds.base)}，第 {odds.hard} 抽硬保底
        {odds.soft ? `，第 ${odds.soft} 抽起采用社区软保底估算` : ''}。单抽曲线假定此前未出货，累计曲线表示截至该抽至少出货一次；
        圆环中心即累计达到 50% 的抽数。超过 600 抽后可按历史间隔微调。
      </p>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="glass-sheen rounded-lg px-3 py-2">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="tabular-nums mt-0.5 text-base font-semibold">{value}</p>
    </div>
  );
}
