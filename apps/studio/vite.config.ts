import { defineConfig } from 'vite';

export default defineConfig({
  base: '/studio/',
  build: {
    outDir: '../../dist/studio-v2',
    emptyOutDir: false,
    rollupOptions: { output: { entryFileNames: 'reader.js', assetFileNames: 'reader.[ext]' } },
  },
});
