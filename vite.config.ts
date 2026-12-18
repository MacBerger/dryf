import { defineConfig } from 'vite';

export default defineConfig({
  base: '/dryf/',
  build: {
    target: 'safari16',
    sourcemap: false,
  },
});
