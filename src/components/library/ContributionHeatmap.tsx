import { useMemo } from 'react';
import dayjs from 'dayjs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { formatHours } from '@/lib/format';

const WEEKDAYS = ['一', '', '三', '', '五', '', '日'];
const MONTH_LABELS = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];

/** 与旧版一致的 5 档配色，但基于主题色阶，浅色主题下同样可读 */
const LEVEL_CLASSES = [
  'bg-muted/60',
  'bg-primary/25',
  'bg-primary/45',
  'bg-primary/70',
  'bg-primary',
];

/**
 * 按「实际时长」分档，而不是按小时。
 * 先前 hours<1 一律算 level1，15 秒和 59 分钟同色，等于把短会话的差别抹平了。
 */
function levelOf(seconds: number): number {
  if (seconds <= 0) return 0;
  if (seconds < 10 * 60) return 1;
  if (seconds < 30 * 60) return 2;
  if (seconds < 90 * 60) return 3;
  return 4;
}

export function ContributionHeatmap({
  data,
  weeks = 26,
  endDate,
}: {
  data: { date: string; total_time: number }[];
  weeks?: number;
  /** 网格的结束日期（YYYY-MM-DD），默认今天；查看历史区间时传入区间末日 */
  endDate?: string;
}) {
  // 提示统一交给 Radix Tooltip：之前每个格子还挂了一套自绘浮层，
  // 悬停时同屏出现两个内容相同的提示，且每次 hover 都让整张热力图重渲染
  const { columns, monthMarkers } = useMemo(() => {
    const byDate = new Map(data.map((d) => [d.date, d.total_time]));
    // 网格必须与左侧刻度同为「周一开头」。原先用 dayjs().endOf('week') 反推起点，
    // 而 dayjs 默认一周从周日开始，算出来的首行是周日，刻度却写着「一/三/五/日」，
    // 整张出勤表的星期整体错位一天
    const anchor = endDate ? dayjs(endDate) : dayjs();
    const thisMonday = anchor.subtract((anchor.day() + 6) % 7, 'day').startOf('day');
    const start = thisMonday.subtract((weeks - 1) * 7, 'day');
    const cols: { date: string; seconds: number | null }[][] = [];
    const markers: { label: string; col: number }[] = [];
    let lastMonth = -1;

    for (let w = 0; w < weeks; w++) {
      const col: { date: string; seconds: number | null }[] = [];
      for (let d = 0; d < 7; d++) {
        const day = start.add(w * 7 + d, 'day');
        const key = day.format('YYYY-MM-DD');
        // 结束日期之后留空，避免把「未来」涂成有游玩
        col.push({ date: key, seconds: day.isAfter(anchor, 'day') ? null : (byDate.get(key) ?? 0) });
      }
      cols.push(col);
      const first = start.add(w * 7, 'day');
      if (first.month() !== lastMonth) {
        lastMonth = first.month();
        markers.push({ label: MONTH_LABELS[first.month()], col: w });
      }
    }
    return { columns: cols, monthMarkers: markers };
  }, [data, weeks, endDate]);

  // 文案与网格必须同窗口：data 是近 6 个月的整份数据，网格只画近 weeks 周，
  // 原先用整份 data 算「近 26 周共 X 天出勤」，比网格里能看到的格子还多（对不上）
  const { activeDays, totalHours } = useMemo(() => {
    let days = 0;
    let hours = 0;
    for (const col of columns) {
      for (const cell of col) {
        if (cell.seconds === null) continue;
        hours += cell.seconds / 3600;
        if (cell.seconds > 0) days += 1;
      }
    }
    return { activeDays: days, totalHours: hours };
  }, [columns]);

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div>
          <CardTitle>出勤表</CardTitle>
          <CardDescription>
            近 {weeks} 周共 {activeDays} 天出勤，合计 {totalHours.toFixed(1)} 小时
          </CardDescription>
        </div>
        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          少
          {LEVEL_CLASSES.map((cls, i) => (
            <span key={i} className={cn('size-3 rounded-[3px]', cls)} />
          ))}
          多
        </div>
      </CardHeader>

      <CardContent>
        <div className="relative overflow-x-auto pb-1">
          <div className="min-w-max">
            {/* 月份刻度 */}
            <div
              className="relative mb-1 ml-7 h-4 text-[10px] text-muted-foreground"
              style={{ width: `${columns.length * 15}px` }}
            >
              {monthMarkers.map((m) => (
                <span key={`${m.col}-${m.label}`} className="absolute" style={{ left: m.col * 15 }}>
                  {m.label}
                </span>
              ))}
            </div>

            <div className="flex gap-2">
              {/* 星期刻度 */}
              <div className="grid shrink-0 grid-rows-7 gap-[3px] text-[10px] text-muted-foreground">
                {WEEKDAYS.map((d, i) => (
                  <span key={i} className="flex h-3 items-center">
                    {d}
                  </span>
                ))}
              </div>

              <div className="flex gap-[3px]">
                {columns.map((col, ci) => (
                  <div key={ci} className="grid grid-rows-7 gap-[3px]">
                    {col.map((cell) => (
                      <Tooltip key={cell.date}>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            disabled={cell.seconds === null}
                            className={cn(
                              'size-3 rounded-[3px] transition-all duration-150',
                              cell.seconds === null && 'bg-transparent',
                              cell.seconds !== null && LEVEL_CLASSES[levelOf(cell.seconds)],
                              'hover:ring-1 hover:ring-ring hover:ring-offset-1 hover:ring-offset-transparent',
                            )}
                            aria-label={`${cell.date} ${formatHours(cell.seconds ?? 0)}`}
                          />
                        </TooltipTrigger>
                        <TooltipContent side="top">
                          {cell.date} · {formatHours(cell.seconds ?? 0)}
                        </TooltipContent>
                      </Tooltip>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
