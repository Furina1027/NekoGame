import { useCallback, useEffect, useMemo, useState } from 'react';
import dayjs from 'dayjs';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDuration, formatHours } from '@/lib/format';
import { ContributionHeatmap } from './ContributionHeatmap';
import type { ActivityRange, GameActivity } from '@/types/domain';

const PERIODS = [7, 30, 90, 180];
const PERIOD_KEY = 'nekogame:library-activity-period';

/**
 * 游玩活跃度面板：区间选择（预设 / 自定义）、统计、出勤表、
 * 游玩记录列表与单条删除。数据来自主进程的 get-game-activity。
 */
export function ActivityPanel({ gameId }: { gameId: number }) {
  const [preset, setPreset] = useState<string>(() => localStorage.getItem(PERIOD_KEY) ?? '180');
  const [range, setRange] = useState<ActivityRange>(() => {
    const saved = Number(localStorage.getItem(PERIOD_KEY));
    return PERIODS.includes(saved) ? saved : 180;
  });
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [activity, setActivity] = useState<GameActivity | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sessionDate, setSessionDate] = useState('');
  const [shown, setShown] = useState(20);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [status, setStatus] = useState('');

  const load = useCallback(
    async (target: ActivityRange = range) => {
      setLoading(true);
      try {
        const data = await window.electronAPI.getGameActivity(gameId, target);
        setActivity(data);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [gameId, range],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // 会话写入/删除后主进程会广播，面板自动刷新
  useEffect(() => window.electronAPI.onGameDataUpdated(() => void load()), [load]);

  // 切换游戏时重置筛选与确认态
  useEffect(() => {
    setSessionDate('');
    setShown(20);
    setConfirmId(null);
    setStatus('');
  }, [gameId]);

  const filteredSessions = useMemo(() => {
    if (!activity) return [];
    return sessionDate ? activity.sessions.filter((session) => session.date === sessionDate) : activity.sessions;
  }, [activity, sessionDate]);

  const delta = useMemo(() => {
    if (!activity || !activity.previousSeconds) return null;
    return Math.round(((activity.seconds - activity.previousSeconds) / activity.previousSeconds) * 100);
  }, [activity]);

  const heatmapData = useMemo(
    () =>
      activity
        ? activity.dates.map((date, index) => ({ date, total_time: activity.values[index] }))
        : [],
    [activity],
  );

  async function removeSession(id: number) {
    try {
      const result = await window.electronAPI.deleteGameSession(gameId, id);
      setConfirmId(null);
      setStatus(
        result === 'active'
          ? '这条记录仍在计时，请退出游戏后再删除。'
          : result === 'missing'
            ? '记录已不存在，已刷新。'
            : '',
      );
      await load();
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }

  function applyCustom() {
    if (!customStart || !customEnd) {
      setStatus('请选择起止日期。');
      return;
    }
    setStatus('');
    setRange({ start: customStart, end: customEnd });
  }

  const today = dayjs().format('YYYY-MM-DD');

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>游玩活跃度</CardTitle>
            <CardDescription>
              {activity ? `${activity.dates[0]} – ${activity.dates.at(-1)}` : '按区间统计游玩时长与记录'}
            </CardDescription>
          </div>
          <Select
            value={preset}
            onValueChange={(value) => {
              setPreset(value);
              if (value === 'custom') return;
              localStorage.setItem(PERIOD_KEY, value);
              setRange(Number(value));
            }}
          >
            <SelectTrigger size="sm" className="w-32" aria-label="活跃度区间">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PERIODS.map((days) => (
                <SelectItem key={days} value={String(days)}>
                  近 {days} 天
                </SelectItem>
              ))}
              <SelectItem value="custom">自定义</SelectItem>
            </SelectContent>
          </Select>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {preset === 'custom' && (
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="date"
                className="w-40"
                aria-label="开始日期"
                max={customEnd || today}
                value={customStart}
                onChange={(event) => setCustomStart(event.target.value)}
              />
              <span className="text-sm text-muted-foreground">至</span>
              <Input
                type="date"
                className="w-40"
                aria-label="结束日期"
                min={customStart || undefined}
                max={today}
                value={customEnd}
                onChange={(event) => setCustomEnd(event.target.value)}
              />
              <Button size="sm" onClick={applyCustom}>
                应用
              </Button>
            </div>
          )}

          {error && <p className="text-sm text-destructive">{error}</p>}
          {status && <p className="text-xs text-muted-foreground">{status}</p>}

          {loading && !activity ? (
            <Skeleton className="h-48" />
          ) : (
            activity && (
              <>
                <div className="grid gap-2 sm:grid-cols-3 xl:grid-cols-6">
                  <Metric
                    label="区间时长"
                    value={formatDuration(activity.seconds)}
                    hint={
                      delta == null
                        ? '上一周期暂无记录'
                        : `较上一周期 ${delta > 0 ? '+' : ''}${delta}%`
                    }
                  />
                  <Metric label="游玩天数" value={`${activity.activeDays} 天`} />
                  <Metric label="游玩次数" value={`${activity.sessions.length} 次`} />
                  <Metric
                    label="出勤日平均"
                    value={activity.activeDays ? formatDuration(activity.seconds / activity.activeDays) : '—'}
                  />
                  <Metric label="最长单次" value={formatDuration(activity.longestSession)} />
                  <Metric label="最长连续" value={activity.longestStreak ? `${activity.longestStreak} 天` : '—'} />
                </div>

                <ContributionHeatmap
                  data={heatmapData}
                  weeks={Math.ceil(activity.dates.length / 7)}
                  endDate={activity.dates.at(-1)}
                />

                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      type="date"
                      className="w-40"
                      aria-label="按日期筛选记录"
                      min={activity.dates[0]}
                      max={activity.dates.at(-1)}
                      disabled={!activity.sessions.length}
                      value={sessionDate}
                      onChange={(event) => {
                        setSessionDate(event.target.value);
                        setShown(20);
                      }}
                    />
                    {sessionDate && (
                      <Button variant="ghost" size="sm" onClick={() => setSessionDate('')}>
                        清除筛选
                      </Button>
                    )}
                    <span className="text-xs text-muted-foreground">共 {filteredSessions.length} 次游玩</span>
                  </div>

                  {filteredSessions.length === 0 ? (
                    <p className="py-4 text-sm text-muted-foreground">这段时间暂无游玩记录。</p>
                  ) : (
                    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
                      {filteredSessions.slice(0, shown).map((session) => (
                        <li key={session.id} className="flex items-center justify-between gap-3 px-3 py-2">
                          <div className="min-w-0">
                            <p className="truncate text-sm">{session.start_time}</p>
                            <p className="tabular-nums text-xs text-muted-foreground">
                              {session.end_time ?? '进行中'} · {formatHours(session.duration)}
                            </p>
                          </div>
                          {confirmId === session.id ? (
                            <div className="flex shrink-0 gap-1">
                              <Button variant="ghost" size="sm" onClick={() => setConfirmId(null)}>
                                取消
                              </Button>
                              <Button variant="destructive" size="sm" onClick={() => void removeSession(session.id)}>
                                确认删除
                              </Button>
                            </div>
                          ) : (
                            <Button variant="ghost" size="sm" onClick={() => setConfirmId(session.id)}>
                              删除
                            </Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {shown < filteredSessions.length && (
                    <Button variant="outline" size="sm" onClick={() => setShown((value) => value + 20)}>
                      加载更多
                    </Button>
                  )}
                </div>
              </>
            )
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="glass-sheen rounded-lg px-3 py-2">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="tabular-nums mt-0.5 text-base font-semibold">{value}</p>
      {hint && <p className="mt-0.5 text-[10px] text-muted-foreground">{hint}</p>}
    </div>
  );
}
