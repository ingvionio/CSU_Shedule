import React, { Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { registerSW } from 'virtual:pwa-register'
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core'
import { StatusBar, Style } from '@capacitor/status-bar'

import { App } from './App'
import { AndroidDownload } from './pages/AndroidDownload'

if (Capacitor.getPlatform() === 'android' && window.iitTheme) {
  const syncBars = () => {
    const dark = document.documentElement.dataset.theme === 'dark'
    // Оба плагина восстанавливают собственный стиль при смене конфигурации Android.
    void Promise.allSettled([
      SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }),
      StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }),
    ])
  }
  window.iitTheme.subscribe(syncBars)
  syncBars()
}

if (Capacitor.isNativePlatform()) {
  // Этот путь обходит старый NavigationRoute WebView при установке APK поверх прежнего.
  if (window.location.pathname === '/downloads/android-start.html') {
    history.replaceState(history.state, '', '/' + window.location.search + window.location.hash)
  }
  void navigator.serviceWorker?.getRegistrations().then((items) => Promise.all(items.map((item) => item.unregister())))
    .catch(() => undefined)
} else {
  registerSW({ immediate: true })
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
})

const isDownloadPage = /^\/download(?:\/index\.html|\/)?$/.test(window.location.pathname)
// ЛК продукта: открывается только по прямому адресу, ссылок из приложения нет.
// Отдельный чанк: студентам код ЛК и графиков не нужен.
const ProductStatistics = lazy(() => import('./pages/product/ProductStatistics').then((module) => ({ default: module.ProductStatistics })))
const isStatisticPage = /^\/statistic(?:\/index\.html|\/)?$/.test(window.location.pathname)

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      {isStatisticPage ? <Suspense fallback={null}><ProductStatistics /></Suspense> : isDownloadPage ? <AndroidDownload /> : <App />}
    </QueryClientProvider>
  </React.StrictMode>,
)
