import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Zama's browser encryption uses several threads only when the page is cross-origin isolated.
const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };

export default defineConfig({
  plugins: [react()],
  server: { port: 5273, strictPort: true, headers },
  preview: { headers },
  optimizeDeps: {
    exclude: ['@zama-fhe/sdk', '@fhevm/sdk'],
    // Loaded on demand. Without this the dev server finds them mid-proof and reloads the page.
    include: ['@semaphore-protocol/identity', '@semaphore-protocol/group', '@semaphore-protocol/proof'],
  },
  worker: { format: 'es' },
  build: { target: 'es2022' },
});
