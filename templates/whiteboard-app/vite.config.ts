import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `base: './'` keeps every asset URL relative, so the build works on the card's route under any path.
export default defineConfig({
  base: './',
  plugins: [react()],
});
