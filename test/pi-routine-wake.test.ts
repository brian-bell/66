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

test("a persisted watch wake leaves the independent briefing wake armed", { timeout: 5000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "66-watch-wake-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const briefingAt = { revision: 3, dueAt: "2026-05-01T13:00:00Z", routineId: "review-queue" };
  const watchAt = { revision: 0, dueAt: "2026-05-01T12:00:00Z", routineId: "release-watch" };
  const observed: { kind: string; input: RoutineWake }[] = [];

  async function open(time: string) {
    const registry = createRegistry();
    const briefing = createRoutineWakeExtension((input) => { observed.push({ kind: "briefing", input }); });
    const watch = createRoutineWakeExtension((input) => { observed.push({ kind: "watch", input }); }, "watch");
    registry.install(briefing.extension);
    registry.install(watch.extension);
    const storage = await openNodeSqliteStorage(join(directory, "pi.sqlite"));
    const harness = await Harness.open(storage, { models: createModels(), registry, now: () => Date.parse(time) }, BACKGROUND_CONTEXT);
    return { briefing, watch, harness };
  }

  async function waitFor(condition: () => boolean) {
    for (let attempt = 0; attempt < 200 && !condition(); attempt++) await setTimeout(5);
    assert.ok(condition());
  }

  const first = await open("2026-05-01T11:00:00Z");
  try {
    const root = await first.harness.root(BACKGROUND_CONTEXT);
    first.harness.resume();
    await first.briefing.arm(first.harness, root, briefingAt);
    await first.watch.arm(first.harness, root, watchAt);
    await waitFor(() => first.harness.wake().at === Date.parse(watchAt.dueAt));
  } finally { await first.harness.close(BACKGROUND_CONTEXT); }

  const restored = await open(watchAt.dueAt);
  try {
    restored.harness.resume();
    await waitFor(() => observed.some(({ kind }) => kind === "watch") && restored.harness.wake().at === Date.parse(briefingAt.dueAt));
    assert.deepEqual(observed, [{ kind: "watch", input: watchAt }]);
  } finally { await restored.harness.close(BACKGROUND_CONTEXT); }

  const later = await open(briefingAt.dueAt);
  try {
    later.harness.resume();
    await waitFor(() => observed.length === 2);
    assert.deepEqual(observed, [{ kind: "watch", input: watchAt }, { kind: "briefing", input: briefingAt }]);
  } finally { await later.harness.close(BACKGROUND_CONTEXT); }
});
