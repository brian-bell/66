import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const repository = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig(({ mode }) => {
  const { PORT = "3066" } = loadEnv(mode, repository, "PORT");
  const api = `http://127.0.0.1:${PORT}`;

  return {
    plugins: [react(), tailwindcss()],
    server: {
      host: "127.0.0.1",
      port: 5166,
      strictPort: true,
      proxy: {
        "/api": { target: api, changeOrigin: true },
        "/healthz": { target: api, changeOrigin: true },
      },
    },
    build: {
      outDir: "../dist/web",
      emptyOutDir: true,
      assetsInlineLimit: 0,
    },
  };
});
