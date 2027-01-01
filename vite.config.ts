import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { bfireDefine } from './vite.shared.ts'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'brand-mark.svg', 'campfire-c.svg', 'campfire-c-dark.svg', 'campfire-c-mono.svg', 'apple-touch-icon.png', 'badge-96.png', 'icon-maskable-512.png'],
      manifest: {
        name: 'BFire',
        short_name: 'BFire',
        description: 'Buy and sell physical stuff with Bitcoin. Both sides lock a refundable deposit.',
        theme_color: '#F3F0EA',
        background_color: '#F3F0EA',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        lang: 'en',
        categories: ['shopping', 'finance'],
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        navigateFallback: '/index.html',
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,svg,png,webp,ico,woff2,webmanifest,txt}'],
        importScripts: ['/notification-click.js'],
      },
    }),
  ],
  define: bfireDefine(),
  resolve: {
    alias: {
      buffer: 'buffer',
    },
  },
})
