import { resolve } from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";

export function registerWeb(app: FastifyInstance) {
  app.register(fastifyStatic, { root: resolve("dist/web"), serve: false });

  for (const path of ["/", "/chat", "/chat/"]) {
    app.get(path, async (_, reply) => reply.sendFile("index.html"));
  }
  app.get<{ Params: { file: string } }>("/assets/:file", async (request, reply) => {
    const { file } = request.params;
    if (!/^[\w-]+\.(css|js|svg|woff2?)$/.test(file)) return reply.callNotFound();
    return reply.sendFile(`assets/${file}`);
  });
}
