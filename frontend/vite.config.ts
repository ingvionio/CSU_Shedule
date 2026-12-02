import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig(({ command, mode }) => {
  const android = mode === 'android'
  const version = command === 'build' ? `0.0.0+${randomBytes(12).toString('hex')}` : ''
  const apiUrl = loadEnv(mode, process.cwd(), 'VITE_').VITE_API_URL || 'https://iit-app.ru'
  return {
    define: {
      __APP_VERSION__: JSON.stringify(version),
      ...(android && { 'import.meta.env.VITE_API_URL': JSON.stringify(apiUrl) }),
    },
    build: {
      outDir: android ? 'dist-android' : 'dist',
      rollupOptions: {
        input: {
          app: fileURLToPath(new URL('./index.html', import.meta.url)),
          ...(!android && {
            download: fileURLToPath(new URL('./download/index.html', import.meta.url)),
            statistic: fileURLToPath(new URL('./statistic/index.html', import.meta.url)),
          }),
        },
      },
    },
    plugins: [
      react(),
      {
        name: 'release-artifacts',
        apply: 'build',
        generateBundle: {
          order: 'post',
          handler(_options, bundle) {
            this.emitFile({
              type: 'asset', fileName: 'build-version.json',
              source: JSON.stringify({ version, platform: android ? 'apk' : 'web', ...(android && { apiUrl }) }),
            })
            if (android) {
              const index = bundle['index.html']
              if (index?.type !== 'asset') this.error('В сборке Android отсутствует index.html')
              this.emitFile({ type: 'asset', fileName: 'downloads/android-start.html', source: index.source })
            }
          },
        },
      },
      // PWA: манифест и свой service worker (src/sw.ts) — он показывает push-уведомления.
      VitePWA({
        disable: android,
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.ts',
        registerType: 'autoUpdate',
        injectRegister: false,
        includeAssets: ['icons/*.png'],
        manifest: {
          name: 'Расписание ИИТ ЧелГУ',
          short_name: 'ИИТ',
          description: 'Расписание ИИТ, задания группы, личные заметки и сообщения',
          lang: 'ru',
          start_url: '/',
          display: 'standalone',
          background_color: '#f4f7fa',
          theme_color: '#152d42',
          icons: [
            { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        // В dev service worker тоже нужен — иначе push не проверить на localhost.
        devOptions: { enabled: true, type: 'module' },
      }),
    ],
    server: {
      proxy: {
        '/api': 'http://localhost:8000',
      },
    },
  }
})
