import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ mode }) => ({
  // נתיבים יחסיים, כדי שהאפליקציה תעבוד גם בתת-תיקייה של GitHub Pages
  base: './',
  worker: { format: 'es' },
  test: { include: ['tests/**/*.test.ts'] },
  plugins: [
    VitePWA({
      disable: mode === 'single', // בקובץ יחיד אין service worker
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      workbox: { globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'] },
      manifest: {
        name: 'מתופפים: נגן לתרגול תופים',
        short_name: 'מתופפים',
        description: 'טעינת שיר, זיהוי קצב והנמכת התופים, הכול בטלפון',
        lang: 'he',
        dir: 'rtl',
        start_url: './',
        scope: './',
        display: 'standalone',
        orientation: 'any',
        background_color: '#101214',
        theme_color: '#101214',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
}));
