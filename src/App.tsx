import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { TitleBar } from '@/components/layout/TitleBar';
import { Sidebar } from '@/components/layout/Sidebar';
import { ScrollArea } from '@/components/ui/scroll-area';
import { PageFallback } from '@/components/common/PageFallback';
import { ErrorBoundary } from '@/components/common/ErrorBoundary';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ToastProvider } from '@/hooks/useToast';
import { useBackground } from '@/hooks/useBackground';
import { useAppearance } from '@/hooks/useAppearance';

const HomePage = lazy(() => import('@/pages/HomePage'));
const LibraryPage = lazy(() => import('@/pages/LibraryPage'));
const ToolsPage = lazy(() => import('@/pages/ToolsPage'));
const SettingsPage = lazy(() => import('@/pages/SettingsPage'));
const GachaPage = lazy(() => import('@/pages/gacha/GachaPage'));

export default function App() {
  const { imageUrl, settings } = useBackground();
  // 外观变量（主题色/卡片不透明度）必须在启动时就应用：hook 是模块级单例，
  // 若只在设置页调用，冷启动时主页会一直用默认的不透明卡片。
  useAppearance();

  return (
    <TooltipProvider>
      <ToastProvider>
        {/* 背景分三层：底色 -> 壁纸原样 -> 均匀遮罩（alpha 由滑块直接控制，对齐上游） */}
        <div className="fixed inset-0 -z-30 bg-background" />
        {imageUrl && (
          <div
            className="app-wallpaper fixed inset-0 -z-20 scale-105 bg-cover bg-center bg-no-repeat"
            style={
              {
                backgroundImage: `url("${imageUrl}")`,
                '--dim': settings.backgroundOpacity,
              } as React.CSSProperties
            }
          />
        )}
        <div
          className="app-scrim pointer-events-none fixed inset-0 -z-10"
          style={
            {
              opacity: imageUrl ? 1 : 0,
              background: 'rgb(12 12 18 / var(--dim, 0.45))',
            } as React.CSSProperties
          }
        />

        <div className="flex h-full flex-col">
          <TitleBar />
          <div className="flex min-h-0 flex-1 gap-3 pr-3 pb-3">
            <Sidebar />
            <main
              className="panel-scroll glass-sheen min-w-0 flex-1 overflow-hidden rounded-2xl"
              style={{ background: 'var(--panel-bg)' }}
            >
              <ScrollArea className="h-full">
                <Suspense fallback={<PageFallback />}>
                  <Routes>
                    <Route
                      path="/"
                      element={
                        <ErrorBoundary label="主页">
                          <HomePage />
                        </ErrorBoundary>
                      }
                    />
                    <Route
                      path="/library"
                      element={
                        <ErrorBoundary label="游戏库">
                          <LibraryPage />
                        </ErrorBoundary>
                      }
                    />
                    <Route
                      path="/tools"
                      element={
                        <ErrorBoundary label="游戏工具">
                          <ToolsPage />
                        </ErrorBoundary>
                      }
                    />
                    <Route
                      path="/tools/:gameId"
                      element={
                        <ErrorBoundary label="抽卡分析">
                          <GachaPage />
                        </ErrorBoundary>
                      }
                    />
                    <Route
                      path="/settings"
                      element={
                        <ErrorBoundary label="设置">
                          <SettingsPage />
                        </ErrorBoundary>
                      }
                    />
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Routes>
                </Suspense>
              </ScrollArea>
            </main>
          </div>
        </div>
      </ToastProvider>
    </TooltipProvider>
  );
}
