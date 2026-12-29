// HealthMonitor: pings /readyz every 60 s and shows the result on the toolbar badge (blank = online, "OFF" = offline).
import type { ApiClient } from "../core/ApiClient";
import type { HealthState } from "../shared/messages";

export interface Badge { set(text: string, color: string): void }
export const chromeBadge: Badge = {
  set(text, color) {
    void chrome.action.setBadgeText({ text });
    void chrome.action.setBadgeBackgroundColor({ color });
  },
};

export class HealthMonitor {
  private state: HealthState = { online: false, checkedAt: 0 };
  private timer: ReturnType<typeof setInterval> | undefined;
  constructor(private readonly api: ApiClient, private readonly badge: Badge, private readonly intervalMs = 60_000, private readonly now = () => Date.now()) {}

  async check(): Promise<HealthState> {
    let online = false;
    try { await this.api.ready(); online = true; } catch { online = false; }
    this.state = { online, checkedAt: this.now() };
    this.badge.set(online ? "" : "OFF", online ? "#2e7d32" : "#c62828");
    return this.state;
  }
  start(): void {
    if (this.timer) return;
    void this.check();
    this.timer = setInterval(() => void this.check(), this.intervalMs);
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
  current(): HealthState { return this.state; }
}
