import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const repository = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig(({ mode }) => {
  const { PORT = "3066" } = loadEnv(mode, repository, "PORT");
  const api = `http://127.0.0.1:${PORT}`;

  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "66-owner-sign-in",
        configureServer(server) {
          server.middlewares.use(async (request, response, next) => {
            const path = request.url?.split("?")[0];
            if (request.method !== "GET" || (path !== "/" && path !== "/chat" && path !== "/chat/")) return next();
            try {
              const auth = await fetch(`${api}/api/chat`, {
                method: "HEAD",
                headers: request.headers.authorization ? { authorization: request.headers.authorization } : {},
                signal: AbortSignal.timeout(3000),
              });
              if (auth.ok) return next();
              const challenge = auth.headers.get("www-authenticate");
              if (challenge) response.setHeader("WWW-Authenticate", challenge);
              response.statusCode = auth.status;
              response.end("Sign in as owner to open 66.");
            } catch {
              response.statusCode = 503;
              response.end("The 66 API is unavailable.");
            }
          });
        },
      },
    ],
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
