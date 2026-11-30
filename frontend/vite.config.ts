import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The relayer SDK loads TFHE/TKMS wasm and can use a thread pool, which
// needs cross-origin isolation. The SDK falls back gracefully (thread pool
// disabled) when the headers are absent, but serving them makes decryption
// faster, so set them in dev and preview.
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  plugins: [react()],
  server: { headers: isolationHeaders },
  preview: { headers: isolationHeaders },
  // The relayer SDK bundles wasm; keep Vite from pre-bundling it with
  // esbuild, which can break wasm loading.
  optimizeDeps: { exclude: ['@zama-fhe/relayer-sdk'] },
  build: { target: 'esnext' },
});
