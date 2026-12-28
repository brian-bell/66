import { test as base } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "../fixtures/free-port.ts";
import type { FixtureWatchVersion } from "../fixtures/watch.ts";

type ChatService = {
  url: string;
  questions: string[];
  releaseReply: () => void;
  releaseResearch: () => void;
  releaseSteer: () => void;
  setBriefingTime: (instant: string) => void;
  checkWatch: (instant: string, version: FixtureWatchVersion) => Promise<void>;
  restart: (hold?: boolean) => Promise<void>;
};

export const testKey = "synthetic-owner-token";
export const test = base.extend<{ service: ChatService; saveTestKey: boolean; multimodal: boolean }>({
  saveTestKey: [true, { option: true }],
  multimodal: [false, { option: true }],
  service: async ({ context, saveTestKey, multimodal }, use) => {
    const directory = await mkdtemp(join(tmpdir(), "66-browser-"));
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const questions: string[] = [];
    let child: ChildProcess | undefined;

    async function start(hold: boolean) {
      const worker = spawn(process.execPath, [
        "test/fixtures/chat-worker.ts", join(directory, "pi.sqlite"), String(port), String(hold),
      ], {
        stdio: ["ignore", "ignore", "inherit", "ipc"],
        env: { ...process.env, SIXTYSIX_TEST_REASONING: multimodal ? "1" : "0", SIXTYSIX_TEST_IMAGES: multimodal ? "1" : "0" },
      });
      child = worker;
      worker.on("message", (message: { question?: string }) => {
        if (message.question) questions.push(message.question);
      });
      await Promise.race([
        once(worker, "message", { signal: AbortSignal.timeout(10_000) }),
        once(worker, "exit").then(([code]) => { throw new Error(`Chat service exited with status ${code}`); }),
      ]);
    }

    async function stop() {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }

    async function checkWatch(watchTime: string, watchVersion: FixtureWatchVersion) {
      const worker = child;
      if (!worker?.connected) throw new Error("Watch fixture is offline");
      const watchCheckId = crypto.randomUUID();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error("Watch check timed out")), 10_000);
        function finish(error?: Error) {
          clearTimeout(timer);
          worker!.off("message", complete);
          if (error) reject(error);
          else resolve();
        }
        function complete(message: { watchCheckId?: string; watchChecked?: boolean; watchError?: string }) {
          if (message.watchCheckId !== watchCheckId) return;
          finish(message.watchChecked ? undefined : new Error(message.watchError ?? "Watch check failed"));
        }
        worker.on("message", complete);
        worker.send({ watchTime, watchVersion, watchCheckId }, (error) => { if (error) finish(error); });
      });
    }

    try {
      await start(true);
      if (saveTestKey) {
        await context.addInitScript(({ origin, key }) => {
          if (location.origin === origin) localStorage.setItem("66:api-key", key);
        }, { origin: url, key: testKey });
      }
      await use({
        url,
        questions,
        releaseReply: () => child?.send({ finish: true }),
        releaseResearch: () => child?.send({ finishResearch: true }),
        releaseSteer: () => child?.send({ finishSteer: true }),
        setBriefingTime: (briefingTime) => child?.send({ briefingTime }),
        checkWatch,
        restart: async (hold = false) => {
          await stop();
          await start(hold);
        },
      });
    } finally {
      await stop();
      await rm(directory, { recursive: true, force: true });
    }
  },
});
