import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createRoutineWakeExtension } from "../src/pi-routine-wake.ts";
import type { RoutineWake } from "../src/routine-dispatch.ts";

test("Pi restores the replacement sleep and wakes it after reopening", { timeout: 5000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-wake-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const before = Date.parse("2026-05-01T11:00:00Z");
  const first = { revision: 1, dueAt: "2026-05-01T12:00:00Z" };
  const replacement = { revision: 2, dueAt: "2026-05-01T13:00:00Z" };
  async function waitUntilParked(harness: Harness, expected: RoutineWake) {
    for (let attempt = 0; attempt < 200 && harness.wake().at !== Date.parse(expected.dueAt); attempt++) await setTimeout(5);
    assert.equal(harness.wake().at, Date.parse(expected.dueAt));
  }

  const reassigned = { ...replacement, routineId: "review-queue" };
  const observed: RoutineWake[] = [];
  const delivered = Promise.withResolvers<RoutineWake>();

  async function open(time: number) {
    const wake = createRoutineWakeExtension((input) => {
      observed.push(input);
      delivered.resolve(input);
    });
    const registry = createRegistry();
    registry.install(wake.extension);
    const storage = await openNodeSqliteStorage(join(directory, "pi.sqlite"));
    const harness = await Harness.open(storage, { models: createModels(), registry, now: () => time }, BACKGROUND_CONTEXT);
    return { wake, harness };
  }

  const { wake, harness } = await open(before);
  try {
    const root = await harness.root(BACKGROUND_CONTEXT);
    harness.resume();
    await wake.arm(harness, root, first);
    await waitUntilParked(harness, first);
    await wake.arm(harness, root, replacement);
    await waitUntilParked(harness, replacement);
    await wake.arm(harness, root, reassigned);
    await waitUntilParked(harness, reassigned);
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }

  const restored = await open(Date.parse(replacement.dueAt));
  try {
    assert.equal(restored.harness.wake().active, true);
    restored.harness.resume();
    const input = await Promise.race([
      delivered.promise,
      setTimeout(1000, undefined, { ref: false }).then(() => assert.fail("Persisted wake did not run")),
    ]);
    assert.deepEqual(input, reassigned);
    assert.deepEqual(observed, [reassigned]);
  } finally {
    await restored.harness.close(BACKGROUND_CONTEXT);
  }
});
