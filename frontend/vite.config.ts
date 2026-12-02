import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    // 沙箱安全策略限制批量删除，不自动清空 outDir
    emptyOutDir: false,
  },
  server: {
    port: 5173,
    host: '127.0.0.1',
    proxy: {
      // 后端默认监听 127.0.0.1:3001
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
})
