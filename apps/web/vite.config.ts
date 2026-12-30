import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The browser wallet's Fiber node (fiber-js, WebAssembly) is about 16 MB. It is its own chunk, loaded
// only when someone starts a wallet; no other page fetches it.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": "http://127.0.0.1:8787" },
    // The wallet needs cross-origin isolation (SharedArrayBuffer), as on the hosted site.
    headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" },
  },
  preview: { headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" } },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 17_000,
    rollupOptions: {
      output: { manualChunks: (id) => (id.includes("@nervosnetwork/fiber-js") ? "fiber-node" : undefined) },
    },
  },
});
