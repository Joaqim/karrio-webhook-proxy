import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { PipelineResult } from "./types.js";

const MAX_IN_MEMORY = 200;

/**
 * The proxy is explicitly not the source of truth for failure state (see
 * AGENTS.md: "the Proxy does not own any failure state") — this log exists
 * purely so the dashboard has something to show. It's fine for it to be
 * lossy across restarts; nothing downstream depends on it.
 */
export class EventLog {
  private readonly entries: PipelineResult[] = [];
  private readonly filePath?: string;

  constructor(filePath?: string) {
    this.filePath = filePath;
  }

  async record(entry: PipelineResult): Promise<void> {
    this.entries.unshift(entry);
    if (this.entries.length > MAX_IN_MEMORY) {
      this.entries.length = MAX_IN_MEMORY;
    }
    if (this.filePath) {
      try {
        await mkdir(dirname(this.filePath), { recursive: true });
        await appendFile(this.filePath, JSON.stringify(entry) + "\n", "utf8");
      } catch (err) {
        // Logging failures should never break the webhook response.
        console.error("EventLog: failed to persist entry to disk", err);
      }
    }
  }

  list(limit = 50): PipelineResult[] {
    return this.entries.slice(0, limit);
  }

  async loadFromDisk(): Promise<void> {
    if (!this.filePath) return;
    try {
      const raw = await readFile(this.filePath, "utf8");
      const lines = raw.trim().split("\n").filter(Boolean);
      const parsed = lines.map((line) => JSON.parse(line) as PipelineResult);
      this.entries.unshift(...parsed.reverse());
      this.entries.length = Math.min(this.entries.length, MAX_IN_MEMORY);
    } catch (err: any) {
      if (err?.code !== "ENOENT") {
        console.error("EventLog: failed to load entries from disk", err);
      }
    }
  }
}
