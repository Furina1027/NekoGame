import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 外观设置（对齐上游 NekoGame 2.4.3 的 appearance 模块）。
 * 主题色驱动卡片边框、按钮高亮等强调色；opacity 控制卡片与弹窗的
 * 整体不透明度。全部通过 CSS 变量生效，见 globals.css。
 */

export interface Appearance {
  /** 边框/强调色，#RRGGBB */
  color: string;
  /** 卡片与弹窗不透明度，40-100 */
  opacity: number;
}

export const APPEARANCE_PRESETS: { name: string; value: string }[] = [
  { name: '丹霞紫', value: '#d5bee7' },
  { name: '雾岚蓝', value: '#b8d2e5' },
  { name: '青瓷绿', value: '#bcd7c4' },
  { name: '月桂金', value: '#ead4a8' },
  { name: '桃汐粉', value: '#e4bbc9' },
  { name: '霜银白', value: '#d6d9e1' },
];

export const DEFAULT_APPEARANCE: Appearance = { color: '#d5bee7', opacity: 88 };

/** 与上游 appearance.js 相同的对比度墨色：亮底配黑字，暗底配白字 */
function contrastInk(channels: [number, number, number]): string {
  const linear = channels.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  return luminance >= Math.sqrt(1.05 * 0.05) - 0.05 ? '#000' : '#fff';
}

function hexToRgb(hex: string): [number, number, number] {
  const bytes = hex.slice(1).match(/../g) ?? ['80', '80', '80'];
  return bytes.map((ch) => parseInt(ch, 16)) as [number, number, number];
}

/** 把外观写到 documentElement 的 CSS 变量上（上游同名变量，衍生逻辑一致） */
function apply(value: Appearance) {
  const style = document.documentElement.style;
  const accent = hexToRgb(value.color);
  const fill = accent.map((channel, i) =>
    Math.round(0.72 * channel + 0.28 * [48, 43, 54][i]),
  ) as [number, number, number];
  style.setProperty('--surface-accent', value.color);
  style.setProperty('--highlight-fill', `rgb(${fill.join(' ')})`);
  style.setProperty('--highlight-ink', contrastInk(fill));
  style.setProperty('--accent-ink', contrastInk(accent));
  style.setProperty('--surface-opacity', String(value.opacity / 100));
}

let current: Appearance = DEFAULT_APPEARANCE;
let loaded = false;
const listeners = new Set<(v: Appearance) => void>();

function commit(next: Appearance) {
  current = next;
  apply(next);
  listeners.forEach((fn) => fn(next));
}

export function useAppearance() {
  const [appearance, setAppearanceState] = useState<Appearance>(current);

  useEffect(() => {
    listeners.add(setAppearanceState);
    return () => {
      listeners.delete(setAppearanceState);
    };
  }, []);

  useEffect(() => {
    if (loaded) return;
    loaded = true;
    window.electronAPI
      .getAppearance()
      .then((value) => {
        if (value) commit(value);
      })
      .catch(() => {});
  }, []);

  /** 拖动滑块即时预览，停止 300ms 后才落盘，避免一次拖动上百次 SQLite 写入 */
  const persistTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (persistTimer.current) clearTimeout(persistTimer.current);
    },
    [],
  );

  const save = useCallback((next: Appearance) => {
    commit(next);
    if (persistTimer.current) clearTimeout(persistTimer.current);
    persistTimer.current = window.setTimeout(() => {
      persistTimer.current = null;
      void window.electronAPI.setAppearance(next).catch(() => {});
    }, 300);
  }, []);

  const reset = useCallback(() => {
    if (persistTimer.current) clearTimeout(persistTimer.current);
    persistTimer.current = null;
    commit(DEFAULT_APPEARANCE);
    void window.electronAPI.setAppearance(DEFAULT_APPEARANCE).catch(() => {});
  }, []);

  return { appearance, save, reset };
}
