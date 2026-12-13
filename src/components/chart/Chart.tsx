import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Chart as ChartJS,
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  type ChartConfiguration,
  DoughnutController,
  Filler,
  Legend,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
  TimeScale,
  Tooltip,
  type ChartData,
  type ChartOptions,
  type ChartType,
  type DefaultDataPoint,
} from 'chart.js';import { useTheme } from '@/hooks/useTheme';

// Chart.js v4 走 tree-shaking，控制器/刻度/插件必须手动注册
ChartJS.register(
  BarController,
  DoughnutController,
  LineController,
  BarElement,
  LineElement,
  PointElement,
  ArcElement,
  CategoryScale,
  LinearScale,
  TimeScale,
  Filler,
  Legend,
  Tooltip,
);

ChartJS.defaults.font.family =
  "'Inter var', 'Inter', -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', sans-serif";
ChartJS.defaults.animation = { duration: 400, easing: 'easeOutQuart' };

/** 以 type 为判别式，options 才会收窄到该图表类型的专属配置（如 doughnut 的 cutout） */
export type ChartProps = {
  [K in ChartType]: {
    type: K;
    data: ChartData<K>;
    options?: ChartOptions<K>;
    height?: number;
    className?: string;
    /** 给读屏的图表描述：canvas 本身对辅助技术不可见 */
    ariaLabel?: string;
    /**
     * 强制重播一次「从 0 长到实际值」的动画。
     * 刷新数据时重算结果常常与原值完全一致（时长只在会话结束时增加），
     * 光看内容变化是察觉不到的，需要调用方显式推进这个信号。
     */
    swapKey?: number;
  };
}[ChartType];

const BASE_OPTIONS = { responsive: true, maintainAspectRatio: false } as const;

/**
 * 调用方几乎都写成 data={{...}} options={{...}}，每次渲染都是新对象。
 * 若按引用比较，父组件每渲染一次就会重建图表实例——画布被清空、入场动画重放，
 * 表现为「点一下刷新数据，卡片里的图闪一两下」。这里改用值比较：
 * 内容没变就完全不碰图表。
 */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

interface Applied {
  type: ChartType;
  data: unknown;
  options: unknown;
  colors: unknown;
}

/**
 * 不传 animation:false —— Chart.js 自带的入场动画（柱子从 0 长到实际值、
 * 折线从底部画出）正是我们要的观感。
 * 之前在这里关掉它，结果命中缓存直接建图时（切回看过的游戏）就没有动画了。
 */
function toConfig(next: Applied) {
  return {
    type: next.type,
    data: next.data as ChartData,
    options: { ...BASE_OPTIONS, ...(next.options as ChartOptions | undefined) },
  } as ChartConfiguration;
}

/**
 * Chart.js 4 的一个坑：animations 解析器会把数据集里所有对象型属性
 * （饼图的 backgroundColor 数组、borderDash 数组等）也当成动画配置，
 * 生成没有 type 的动画。这些值一旦变化，动画器插值时 this._fn 为 undefined
 * 就直接抛异常；而 Chart.js 全局只有一个动画器，异常后整个应用的图表
 * 都不再绘制（表现为刷新后饼图、时长图全部消失）。
 *
 * 这里在第一次拿到动画实例时给 Animation.prototype.tick 装一次保护：
 * 无法插值的属性直接落到目标值，而不是让异常拖死全局动画器。
 */
let animationGuarded = false;

function guardAnimations(chart: ChartJS) {
  if (animationGuarded) return;
  const sources: unknown[] = [];
  for (const meta of chart.getSortedVisibleDatasetMetas()) {
    sources.push(meta.dataset, ...meta.data);
  }
  sources.push(...Object.values(chart.scales ?? {}), chart.tooltip);

  let animation: { tick: (date: number) => void } | undefined;
  for (const source of sources) {
    const animations = (source as { $animations?: Record<string, { tick: (date: number) => void }> } | undefined)
      ?.$animations;
    animation = animations && Object.values(animations)[0];
    if (animation) break;
  }
  if (!animation) return;

  const proto = Object.getPrototypeOf(animation) as {
    tick: (this: GuardedAnimation, date: number) => void;
  };
  const original = proto.tick;
  proto.tick = function (this: GuardedAnimation, date: number) {
    if (typeof this._fn !== 'function') {
      this._target[this._prop] = this._to;
      this._active = false;
      return;
    }
    original.call(this, date);
  };
  animationGuarded = true;
}

interface GuardedAnimation {
  _fn?: unknown;
  _target: Record<string, unknown>;
  _prop: string;
  _to: unknown;
  _active: boolean;
}

/**
 * Chart.js 的薄封装。
 * 实例只在挂载时创建一次（容器宽度为 0 时推迟到 ResizeObserver 报到尺寸再建），
 * 之后数据变化走 chart.update() 原地更新，不清空画布。
 *
 * 关于「图表突然变空白」：Chart.js 一旦在隐藏容器（display:none / 0 尺寸）里
 * 初始化或被 resize 到 0x0，就会把 0 尺寸缓存下来，之后即使容器恢复尺寸也不会
 * 自动重绘；后台窗口里 requestAnimationFrame 还会被暂停，动画停在第一帧。
 * 所以这里三条纪律：0 尺寸绝不 resize、尺寸恢复后强制 resize + 无动画重绘、
 * 建图失败要能被看见（而不是留一张白画布）。
 */
export function Chart({ type, data, options, height = 260, className, ariaLabel, swapKey }: ChartProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ChartJS | null>(null);
  const appliedRef = useRef<Applied | null>(null);
  const [failed, setFailed] = useState(false);
  const { colors } = useTheme();

  // 建图时需要读到最新的 props，所以用 ref 透传，避免把实例生命周期绑到数据上
  const latest = useRef<Applied>({ type, data, options, colors });
  latest.current = { type, data, options, colors };

  const createChart = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap || chartRef.current) return;
    // 在隐藏的 Tab 里挂载时容器尺寸是 0，此时建图会把 0x0 缓存下来
    if (wrap.clientWidth === 0 || wrap.clientHeight === 0) return;
    try {
      chartRef.current = new ChartJS(canvas, toConfig(latest.current));
      appliedRef.current = latest.current;
      guardAnimations(chartRef.current);
      setFailed(false);
    } catch (error) {
      console.error('[chart] 创建图表失败:', error);
      setFailed(true);
    }
  }, []);

  // 失败重试：failed 回到 false 后 canvas 会重新挂上，这里补建一次
  useEffect(() => {
    if (!failed) createChart();
  }, [failed, createChart]);

  // 画布尺寸看门狗：建图/更新之后过一会儿检查一次，发现 Chart.js 记住了 0 尺寸
  // （典型是在隐藏容器里初始化过）就立刻恢复尺寸并无动画重绘一次。
  // 这是最后一道保险：不依赖 ResizeObserver / visibilitychange 是否能正常触发。
  const healTimer = useRef<number | null>(null);
  const scheduleHealCheck = useCallback(() => {
    if (healTimer.current) window.clearTimeout(healTimer.current);
    healTimer.current = window.setTimeout(() => {
      const wrap = wrapRef.current;
      const chart = chartRef.current;
      if (!chart) {
        createChart();
        return;
      }
      if (!wrap || wrap.clientWidth === 0 || wrap.clientHeight === 0) return;
      const area = chart.chartArea;
      const blank = chart.width === 0
        || chart.height === 0
        || !area
        || area.width === 0
        || area.height === 0;
      if (!blank) return;
      chart.resize();
      chart.update('none');
    }, 800);
  }, [createChart]);

  // 生命周期：创建一次 + 监听容器尺寸，卸载时销毁。
  // 用 useLayoutEffect 而不是 useEffect：后者在浏览器已经画出空白画布之后才跑，
  // 切换面板时仍会看到一闪空白；前者同步执行，首帧就带上内容。
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    createChart();
    scheduleHealCheck();
    if (!wrap) return;

    const observer = new ResizeObserver(() => {
      const width = wrap.clientWidth;
      const heightPx = wrap.clientHeight;
      // 容器被隐藏时不能 resize：Chart.js 会把画布缩成 0x0 并记住，切回来即空白
      if (width === 0 || heightPx === 0) return;
      const chart = chartRef.current;
      if (!chart) {
        createChart();
        scheduleHealCheck();
        return;
      }
      chart.resize();
    });
    observer.observe(wrap);

    // 窗口从托盘/最小化恢复时 ResizeObserver 不一定触发（尺寸没变），
    // 这里补一次：resize + 无动画重绘，保证内容一定画上，不依赖被暂停的 rAF
    const repaint = () => {
      if (document.visibilityState !== 'visible') return;
      const chart = chartRef.current;
      if (!chart) {
        createChart();
        return;
      }
      chart.resize();
      chart.update('none');
    };
    document.addEventListener('visibilitychange', repaint);
    window.addEventListener('focus', repaint);

    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', repaint);
      window.removeEventListener('focus', repaint);
      if (healTimer.current) {
        window.clearTimeout(healTimer.current);
        healTimer.current = null;
      }
      try {
        chartRef.current?.destroy();
      } catch {
        /* 已经销毁过 */
      }
      chartRef.current = null;
      appliedRef.current = null;
    };
  }, [createChart, scheduleHealCheck]);

  // 数据同步：内容真的变了才动图表；swapKey 推进时即使数值相同也要重播一次动画
  const lastSwapKey = useRef<number | undefined>(undefined);
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) {
      // 还没建出来（容器曾经是 0 尺寸）：补建一次，成功后用最新数据
      createChart();
      return;
    }
    const next = latest.current;
    const prev = appliedRef.current;

    // 刷新信号：跳过首次，只在真正推进时算「强制重播」
    const forced =
      swapKey !== undefined &&
      lastSwapKey.current !== undefined &&
      lastSwapKey.current !== swapKey;
    lastSwapKey.current = swapKey;

    if (
      !forced &&
      prev &&
      prev.type === next.type &&
      prev.colors === next.colors &&
      sameValue(prev.data, next.data) &&
      sameValue(prev.options, next.options)
    ) {
      return;
    }

    // 画布尺寸曾经被压成 0（在隐藏容器里 update 过）时先恢复尺寸再画
    if (chart.width === 0 || chart.height === 0) chart.resize();

    if (prev && prev.type === next.type) {
      // 同类型：原地更新。Chart.js 每次 update 都会重跑「从 0 长到实际值」，
      // 所以数值没变时也会重播——这正是刷新时想要的反馈。
      chart.data = next.data as ChartData;
      chart.options = { ...BASE_OPTIONS, ...(next.options as ChartOptions | undefined) };
      chart.update();
      // 更新后动画实例已生成：装一次保护，防止无 type 的动画拖死全局动画器
      guardAnimations(chart);
    } else {
      // 图表类型变了才需要重建
      try {
        chart.destroy();
      } catch {
        /* 已经销毁过 */
      }
      chartRef.current = null;
      appliedRef.current = null;
      createChart();
    }
    appliedRef.current = next;
    scheduleHealCheck();
  }, [type, data, options, colors, swapKey, createChart, scheduleHealCheck]);

  return (
    <div
      ref={wrapRef}
      className={className}
      style={{ height }}
      role={ariaLabel ? 'img' : undefined}
      aria-label={ariaLabel}
    >
      {/* 建图失败时给个明确的提示，不要留一张白画布让人以为「数据没了」；
          点一下就把 canvas 挂回去并重试建图 */}
      {failed ? (
        <button
          type="button"
          onClick={() => setFailed(false)}
          className="flex h-full w-full items-center justify-center text-xs text-muted-foreground hover:text-foreground"
        >
          图表渲染失败，点这里重试
        </button>
      ) : (
        <canvas ref={canvasRef} />
      )}
    </div>
  );
}

export type { DefaultDataPoint };
