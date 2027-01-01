import { useCallback, useEffect, useRef, useState } from 'react';
import type { BackgroundSettings } from '@/types/domain';

const DEFAULT_SETTINGS: BackgroundSettings = {
  backgroundImage: null,
  backgroundOpacity: 0.45,
};

let current: BackgroundSettings = DEFAULT_SETTINGS;
const listeners = new Set<(s: BackgroundSettings) => void>();

function apply(next: BackgroundSettings) {
  current = next;
  listeners.forEach((fn) => fn(next));
}

export function useBackground() {
  const [settings, setSettings] = useState<BackgroundSettings>(current);

  useEffect(() => {
    listeners.add(setSettings);
    return () => {
      listeners.delete(setSettings);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    window.electronAPI
      .loadBackgroundSettings()
      .then((raw) => {
        if (cancelled) return;
        apply({
          backgroundImage: raw.backgroundImage || null,
          backgroundOpacity: Number(raw.backgroundOpacity ?? DEFAULT_SETTINGS.backgroundOpacity),
        });
      })
      .catch(() => {});
    const off = window.electronAPI.onBackgroundSettings((next) => apply(next));
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  const fileUrl = (filePath: string | null) =>
    filePath ? window.electronAPI.filePathToURL(filePath) : '';

  /**
   * 拖动滑块时先只更新界面，停止拖动 300ms 后再落盘，
   * 否则一次拖动会产生上百次 SQLite 写入。
   */
  const persistTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (persistTimer.current) clearTimeout(persistTimer.current);
    },
    [],
  );

  const persist = useCallback(() => {
    if (persistTimer.current) clearTimeout(persistTimer.current);
    persistTimer.current = window.setTimeout(() => {
      persistTimer.current = null;
      const entries: [string, string][] = [
        ['backgroundImage', current.backgroundImage ?? ''],
        ['backgroundOpacity', String(current.backgroundOpacity)],
      ];
      void Promise.all(
        entries.map(([k, v]) => window.electronAPI.saveBackgroundSettings(k, v)),
      );
    }, 300);
  }, []);

  const update = useCallback(
    (patch: Partial<BackgroundSettings>) => {
      apply({ ...current, ...patch });
      persist();
    },
    [persist],
  );

  const restoreDefault = useCallback(async () => {
    if (persistTimer.current) clearTimeout(persistTimer.current);
    persistTimer.current = null;
    await window.electronAPI.restoreDefaultBackgroundSettings();
    apply(DEFAULT_SETTINGS);
  }, []);

  return {
    settings,
    imageUrl: fileUrl(settings.backgroundImage),
    update,
    restoreDefault,
  };
}
