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
        name: 'Sleep',
        short_name: 'Sleep',
        description: "A toddler's sleep, his schedule and his best bedtime, shared between two phones",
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
