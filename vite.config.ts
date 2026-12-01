import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { VitePWA } from 'vite-plugin-pwa';

// base is the GitHub Pages sub-path: https://<user>.github.io/baby-app/
export default defineConfig({
  base: '/baby-app/',
  plugins: [
    svelte(),
    VitePWA({
      registerType: 'autoUpdate',
      // Registered in src/lib/update.ts, which also checks for a new version on reopen.
      injectRegister: false,
      includeAssets: ['apple-touch-icon.png'],
      manifest: {
        name: 'Kid App',
        short_name: 'Kids',
        description: 'Sleep, feeds, screens and tummy time for a toddler and a baby, shared between two phones',
        start_url: '.',
        scope: '.',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#f4f3f8',
        theme_color: '#3d4a8a',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ],
        // Long-press the icon on Android for these; each can be dragged out as an
        // icon of its own. Each opens the app and does it at once (App.svelte, ?do=).
        shortcuts: [
          { name: 'TV on or off', short_name: 'TV', url: './?do=screen', icons: [{ src: 'shortcut-tv.png', sizes: '96x96', type: 'image/png' }] },
          { name: 'Tummy time start or stop', short_name: 'Tummy', url: './?do=tummy', icons: [{ src: 'shortcut-tummy.png', sizes: '96x96', type: 'image/png' }] },
          { name: 'Baby feeds', short_name: 'Feed', url: './?do=feed', icons: [{ src: 'shortcut-feed.png', sizes: '96x96', type: 'image/png' }] },
          { name: 'Baby fussy now', short_name: 'Fussy', url: './?do=fussy', icons: [{ src: 'shortcut-fussy.png', sizes: '96x96', type: 'image/png' }] }
        ]
      },
      workbox: {
        // The shell is cached so the app opens with no signal; data lives in IndexedDB.
        globPatterns: ['**/*.{js,css,html,png,svg,woff2}'],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
        // The push and notification-tap handlers live in public/push-sw.js.
        importScripts: ['push-sw.js']
      }
    })
  ],
  test: { environment: 'node', include: ['src/**/*.test.ts'] }
});
