import assert from "node:assert/strict";
import test from "node:test";
import {
  ImportResidentsJobConflictError,
  ImportResidentsJobRunError,
  ImportResidentsJobStore,
  type ImportResidentsJobResult,
} from "./import-residents-job";

const emptyResult = (): ImportResidentsJobResult => ({
  imported: 0,
  linked: 0,
  updated: 0,
  needsReview: 0,
  skipped: 0,
  errors: [],
  warnings: [],
});

function harness(retentionMs = 1_000) {
  let milliseconds = 0;
  const tasks: (() => void)[] = [];
  const store = new ImportResidentsJobStore(
    retentionMs,
    () => new Date(milliseconds),
    () => "job-1",
    (task) => tasks.push(task),
  );
  return {
    store,
    advance: (amount: number) => { milliseconds += amount; },
    run: async () => {
      tasks.shift()?.();
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
}

test("reports examined profiles separately from commit and completes after later phases", async () => {
  const h = harness();
  h.store.start(7, 2, async (progress) => {
    progress.beginProfiles();
    try {
      // mocked profile work
    } finally {
      progress.profileExamined();
    }
    try {
      // mocked skipped profile work
    } finally {
      progress.profileExamined();
    }
    const result = { ...emptyResult(), imported: 1, skipped: 1 };
    progress.profilesCommitted(result);
    progress.beginEnrichment(1);
    progress.enrichmentStarted("Main Gate");
    progress.enrichmentFinished();
    progress.beginGroups(1);
    progress.groupStarted("Main Gate");
    progress.groupFinished();
    return result;
  });

  assert.equal(h.store.getLatest(7)?.phase, "queued");
  await h.run();
  const completed = h.store.getLatest(7)!;
  assert.equal(completed.status, "completed");
  assert.equal(completed.phase, "complete");
  assert.equal(completed.processed, 2);
  assert.equal(completed.profilesCommitted, true);
  assert.equal(completed.result?.imported, 1);
});

test("enforces one process-wide runner while progress remains owner scoped", async () => {
  const h = harness();
  let finish!: (result: ImportResidentsJobResult) => void;
  const pending = new Promise<ImportResidentsJobResult>((resolve) => { finish = resolve; });
  h.store.start(7, 1, async () => pending);
  assert.throws(
    () => h.store.start(8, 1, async () => emptyResult()),
    ImportResidentsJobConflictError,
  );
  assert.equal(h.store.getLatest(8), null);
  h.run();
  finish(emptyResult());
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(h.store.getLatest(7)?.status, "completed");
});

test("transaction rollback fails with zero result counters and no committed claim", async () => {
  const h = harness();
  h.store.start(7, 2, async (progress) => {
    progress.beginProfiles();
    progress.profileExamined();
    throw new ImportResidentsJobRunError("Profile transaction rolled back; no profile changes were saved.", {
      ...emptyResult(),
      errors: ["Import transaction failed"],
    });
  });
  await h.run();
  const failed = h.store.getLatest(7)!;
  assert.equal(failed.status, "failed");
  assert.equal(failed.profilesCommitted, false);
  assert.equal(failed.processed, 1);
  assert.equal(failed.result?.imported, 0);
  assert.equal(failed.result?.linked, 0);
  assert.equal(failed.result?.skipped, 0);
});

test("unexpected post-commit failure preserves terminal counts and warns of uncertainty", async () => {
  const h = harness();
  h.store.start(7, 1, async (progress) => {
    progress.beginProfiles();
    progress.profileExamined();
    progress.profilesCommitted({ ...emptyResult(), linked: 1 });
    progress.beginEnrichment(1);
    throw new Error("connection lost");
  });
  await h.run();
  const failed = h.store.getLatest(7)!;
  assert.equal(failed.status, "failed");
  assert.equal(failed.profilesCommitted, true);
  assert.equal(failed.result?.linked, 1);
  assert.match(failed.message, /uncertain/);
  assert.doesNotMatch(failed.message, /roll(ed)? back/i);
});

test("terminal jobs expire and a fresh process has no progress", async () => {
  const h = harness(10);
  h.store.start(7, 0, async () => emptyResult());
  await h.run();
  assert.ok(h.store.getLatest(7));
  h.advance(11);
  assert.equal(h.store.getLatest(7), null);
  assert.equal(new ImportResidentsJobStore().getLatest(7), null);
});