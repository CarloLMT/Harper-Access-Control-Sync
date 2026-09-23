import { randomUUID } from "node:crypto";

export type ImportResidentsJobStatus = "running" | "completed" | "failed";
export type ImportResidentsJobPhase =
  | "queued"
  | "profiles"
  | "enrichment"
  | "groups"
  | "complete"
  | "failed";

export interface ImportResidentsJobResult {
  imported: number;
  linked: number;
  updated: number;
  needsReview: number;
  skipped: number;
  errors: string[];
  warnings: string[];
}

export interface ImportResidentsJob {
  id: string;
  status: ImportResidentsJobStatus;
  phase: ImportResidentsJobPhase;
  total: number;
  processed: number;
  phaseProcessed: number;
  phaseTotal: number;
  profilesCommitted: boolean;
  startedAt: string;
  updatedAt: string;
  result: ImportResidentsJobResult | null;
  message: string;
  currentSite: string | null;
}

export interface ImportResidentsJobProgress {
  beginProfiles(): void;
  profileExamined(): void;
  profilesCommitted(result: ImportResidentsJobResult): void;
  beginEnrichment(total: number): void;
  enrichmentStarted(site: string): void;
  enrichmentFinished(): void;
  beginGroups(total: number): void;
  groupStarted(site: string): void;
  groupFinished(): void;
}

export class ImportResidentsJobConflictError extends Error {}

export class ImportResidentsJobRunError extends Error {
  constructor(
    message: string,
    readonly result: ImportResidentsJobResult,
  ) {
    super(message);
  }
}

interface StoredJob {
  ownerId: number;
  state: ImportResidentsJob;
  committedResult: ImportResidentsJobResult | null;
  expiresAt: number | null;
}

type Clock = () => Date;
type IdFactory = () => string;

function cloneResult(result: ImportResidentsJobResult | null): ImportResidentsJobResult | null {
  return result ? { ...result, errors: [...result.errors], warnings: [...result.warnings] } : null;
}

/**
 * Process-local job storage. Jobs intentionally disappear on process restart;
 * terminal jobs are retained only for a bounded period.
 */
export class ImportResidentsJobStore {
  private readonly jobsByOwner = new Map<number, StoredJob>();
  private running: StoredJob | null = null;

  constructor(
    private readonly retentionMs = 24 * 60 * 60 * 1_000,
    private readonly clock: Clock = () => new Date(),
    private readonly idFactory: IdFactory = randomUUID,
    private readonly schedule: (task: () => void) => void = setImmediate,
  ) {}

  getLatest(ownerId: number): ImportResidentsJob | null {
    this.prune();
    const job = this.jobsByOwner.get(ownerId);
    return job ? this.snapshot(job.state) : null;
  }

  start(
    ownerId: number,
    total: number,
    runner: (progress: ImportResidentsJobProgress) => Promise<ImportResidentsJobResult>,
    onUnexpectedError?: (error: unknown, job: ImportResidentsJob) => void,
  ): ImportResidentsJob {
    this.prune();
    if (this.running?.state.status === "running") {
      throw new ImportResidentsJobConflictError(
        "A resident import is already running in this API process. Its owner can poll their latest import progress.",
      );
    }

    const now = this.clock().toISOString();
    const stored: StoredJob = {
      ownerId,
      committedResult: null,
      expiresAt: null,
      state: {
        id: this.idFactory(),
        status: "running",
        phase: "queued",
        total,
        processed: 0,
        phaseProcessed: 0,
        phaseTotal: total,
        profilesCommitted: false,
        startedAt: now,
        updatedAt: now,
        result: null,
        message: "Import queued. No profiles have been saved yet.",
        currentSite: null,
      },
    };
    this.running = stored;
    this.jobsByOwner.set(ownerId, stored);

    const update = (patch: Partial<ImportResidentsJob>): void => {
      if (stored.state.status !== "running") return;
      Object.assign(stored.state, patch, { updatedAt: this.clock().toISOString() });
    };
    const progress: ImportResidentsJobProgress = {
      beginProfiles: () => update({
        phase: "profiles",
        phaseProcessed: stored.state.processed,
        phaseTotal: total,
        currentSite: null,
        message: "Examining selected profiles in one transaction. Changes are not committed yet.",
      }),
      profileExamined: () => {
        const processed = Math.min(total, stored.state.processed + 1);
        update({
          processed,
          phaseProcessed: processed,
          message: `Examined ${processed} of ${total} selected profiles; changes are not committed yet.`,
        });
      },
      profilesCommitted: (result) => {
        stored.committedResult = result;
        update({
          profilesCommitted: true,
          message: "Profile and account changes committed. Controller enrichment has not finished.",
        });
      },
      beginEnrichment: (phaseTotal) => update({
        phase: "enrichment",
        phaseProcessed: 0,
        phaseTotal,
        currentSite: null,
        message: phaseTotal === 0
          ? "No committed profiles require controller enrichment."
          : "Enriching committed profiles from their controller sites.",
      }),
      enrichmentStarted: (site) => update({
        currentSite: site,
        message: "Enriching a committed profile from the current controller site.",
      }),
      enrichmentFinished: () => {
        const phaseProcessed = Math.min(stored.state.phaseTotal, stored.state.phaseProcessed + 1);
        update({
          phaseProcessed,
          currentSite: null,
          message: `Finished ${phaseProcessed} of ${stored.state.phaseTotal} profile enrichment attempts.`,
        });
      },
      beginGroups: (phaseTotal) => update({
        phase: "groups",
        phaseProcessed: 0,
        phaseTotal,
        currentSite: null,
        message: phaseTotal === 0
          ? "No controller sites require group enrichment."
          : "Refreshing group memberships for imported controller sites.",
      }),
      groupStarted: (site) => update({
        currentSite: site,
        message: "Refreshing group memberships for the current controller site.",
      }),
      groupFinished: () => {
        const phaseProcessed = Math.min(stored.state.phaseTotal, stored.state.phaseProcessed + 1);
        update({
          phaseProcessed,
          currentSite: null,
          message: `Finished ${phaseProcessed} of ${stored.state.phaseTotal} site group refresh attempts.`,
        });
      },
    };

    this.schedule(() => {
      void runner(progress).then((result) => {
        this.terminalize(stored, {
          status: "completed",
          phase: "complete",
          phaseProcessed: stored.state.phaseTotal,
          result: cloneResult(result),
          currentSite: null,
          message: "Import, controller enrichment, and group refresh finished.",
        });
      }).catch((error: unknown) => {
        const known = error instanceof ImportResidentsJobRunError;
        const result = known ? error.result : stored.committedResult;
        const message = known
          ? error.message
          : stored.state.profilesCommitted
            ? "Import stopped unexpectedly after profiles were committed. Saved profile state may be complete, but enrichment status is uncertain."
            : "Import stopped unexpectedly before a confirmed commit. Saved profile state is uncertain.";
        this.terminalize(stored, {
          status: "failed",
          phase: "failed",
          result: cloneResult(result),
          currentSite: null,
          message,
        });
        if (!known) onUnexpectedError?.(error, this.snapshot(stored.state));
      });
    });

    return this.snapshot(stored.state);
  }

  private terminalize(stored: StoredJob, patch: Partial<ImportResidentsJob>): void {
    if (stored.state.status !== "running") return;
    Object.assign(stored.state, patch, { updatedAt: this.clock().toISOString() });
    stored.expiresAt = this.clock().getTime() + this.retentionMs;
    if (this.running === stored) this.running = null;
  }

  private prune(): void {
    const now = this.clock().getTime();
    for (const [ownerId, job] of this.jobsByOwner) {
      if (job.expiresAt !== null && job.expiresAt <= now) this.jobsByOwner.delete(ownerId);
    }
  }

  private snapshot(job: ImportResidentsJob): ImportResidentsJob {
    return { ...job, result: cloneResult(job.result) };
  }
}