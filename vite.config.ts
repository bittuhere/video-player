import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// base './' makes the build work both at a domain root and under a
// GitHub Pages project sub-path (https://user.github.io/repo/).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  server: { host: '0.0.0.0', port: 5173, allowedHosts: true },
  preview: { host: '0.0.0.0', port: 4173, allowedHosts: true },
});
