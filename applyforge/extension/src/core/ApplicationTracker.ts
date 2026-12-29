// ApplicationTracker client: records applications through the API (409 -> duplicate), keeping a local copy so the
// Tracker screen works offline. Local records are marked pending_sync until the backend accepts them.
import type { Application, ApplicationStatus } from "../shared/types";
import { ApiError, isOffline, type ApiClient, type ApplicationCreate } from "./ApiClient";
import type { KeyValueStore } from "./storage";
import { systemClock, type Clock } from "./CacheManager";
import { normalizeJobUrl } from "./DuplicateApplicationDetector";

/** Same rule as the backend: only these states make a second application for the job a duplicate. */
const DUPLICATE_STATES: ReadonlySet<ApplicationStatus> = new Set<ApplicationStatus>(["submitted", "unverified"]);

const LOCAL = "af.applications";
export type TrackedApplication = Application & { pending_sync?: boolean };
export type CreateOutcome = { ok: true; application: TrackedApplication } | { ok: false; duplicate: true; existing_id: string };

export class ApplicationTracker {
  constructor(private readonly api: ApiClient, private readonly store: KeyValueStore, private readonly clock: Clock = systemClock) {}

  private async local(): Promise<TrackedApplication[]> { return (await this.store.get<TrackedApplication[]>(LOCAL)) ?? []; }
  private async save(list: TrackedApplication[]): Promise<void> { await this.store.set(LOCAL, list.slice(0, 500)); }
  private async upsert(app: TrackedApplication): Promise<void> {
    const list = (await this.local()).filter((a) => a.id !== app.id);
    await this.save([app, ...list]);
  }

  async create(input: ApplicationCreate): Promise<CreateOutcome> {
    try {
      const app = await this.api.createApplication(input);
      await this.upsert(app);
      return { ok: true, application: app };
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const existing = (e.body as { existing_id?: string } | undefined)?.existing_id ?? (e.detail as { existing_id?: string } | undefined)?.existing_id ?? "";
        return { ok: false, duplicate: true, existing_id: existing };
      }
      if (!isOffline(e)) throw e;
      // Offline: an open local record for the same job is updated in place (e.g. Approve again after a refused submit).
      const url = normalizeJobUrl(input.job_url);
      const open = (await this.local()).find((a) => a.id.startsWith("local-") && normalizeJobUrl(a.job_url) === url && !DUPLICATE_STATES.has(a.status));
      if (open) {
        const updated: TrackedApplication = { ...open, ...input, id: open.id, created_at: open.created_at, pending_sync: true };
        delete (updated as { override_duplicate?: boolean }).override_duplicate;
        await this.upsert(updated);
        return { ok: true, application: updated };
      }
      const app: TrackedApplication = { id: `local-${this.clock.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, ...input, approved_at: input.approved_at, created_at: new Date(this.clock.now()).toISOString(), pending_sync: true };
      await this.upsert(app);
      return { ok: true, application: app };
    }
  }

  async setStatus(id: string, status: ApplicationStatus): Promise<TrackedApplication | undefined> {
    const current = (await this.local()).find((a) => a.id === id);
    if (!id.startsWith("local-")) {
      try { const app = await this.api.patchApplication(id, status); await this.upsert(app); return app; } catch (e) { if (!isOffline(e)) throw e; }
    }
    if (!current) return undefined;
    const updated = { ...current, status, pending_sync: true };
    await this.upsert(updated);
    return updated;
  }

  /** Server list when online (merged with unsynced local records), else the local copy. */
  async list(status?: ApplicationStatus): Promise<TrackedApplication[]> {
    const local = await this.local();
    try {
      const remote = await this.api.listApplications(status);
      const pending = local.filter((a) => a.pending_sync && (!status || a.status === status));
      return [...pending, ...remote];
    } catch (e) {
      if (!isOffline(e) && !(e instanceof ApiError && e.status === 401)) throw e;
      return status ? local.filter((a) => a.status === status) : local;
    }
  }
}
