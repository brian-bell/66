import { resolve } from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";

type GoogleCallback = (state: unknown, code: unknown, error: unknown) => Promise<string | undefined>;

export function registerWeb(app: FastifyInstance, googleCallback?: GoogleCallback) {
  app.register(fastifyStatic, { root: resolve("dist/web"), serve: false });

  app.get<{ Querystring: { state?: unknown; code?: unknown; error?: unknown } }>("/", async ({ method, query }, reply) => {
    if (googleCallback && method === "GET" && (query.code !== undefined || query.error !== undefined)) {
      const destination = await googleCallback(query.state, query.code, query.error);
      if (destination) return reply.redirect(destination, 303);
      return reply.code(400).type("text/plain").send("This Google connection request expired or is invalid. Return to 66 and try again.");
    }
    return reply.sendFile("index.html");
  });
  for (const path of ["/chat", "/chat/", "/chat/:threadId", "/routines", "/routines/", "/routines/:routineId",
    "/watches/:watchId", "/activity", "/activity/", "/settings", "/settings/profile", "/settings/connections"]) {
    app.get(path, async (_, reply) => reply.sendFile("index.html"));
  }
  app.get<{ Params: { file: string } }>("/assets/:file", async (request, reply) => {
    const { file } = request.params;
    if (!/^[\w-]+\.(css|js|svg|woff2?)$/.test(file)) return reply.callNotFound();
    return reply.sendFile(`assets/${file}`);
  });
}
