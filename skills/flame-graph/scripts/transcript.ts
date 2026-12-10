import { closeSync, openSync, readFileSync, readSync } from "node:fs";

export const USAGE_KINDS = ["input", "output", "cacheRead", "cacheWrite"] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];
export type Usage = Record<UsageKind, number> & { cost?: Record<UsageKind, number> };

export type Span = {
  agentPath: string[];
  name: string;
  detail?: string;
  startMs: number;
  durationMs: number;
  estimated?: boolean;
  firstTokenMs?: number;
  usage?: Usage;
};

export type Entry = Record<string, any>;

const FIRST_LINE_CHUNK_BYTES = 65536;

export function readJsonl(path: string): Entry[] {
  const entries: Entry[] = [];
  const lines = readFileSync(path, "utf8").split("\n");
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch (cause) {
      throw new Error(`${path}:${index + 1}: not a JSON record`, { cause });
    }
  }
  return entries;
}

// Reads only up to the first newline: a large transcript tree is scanned by its header lines.
export function readFirstRecord(path: string): Entry | undefined {
  const fd = openSync(path, "r");
  const chunk = Buffer.alloc(FIRST_LINE_CHUNK_BYTES);
  const parts: Buffer[] = [];
  try {
    for (;;) {
      const bytesRead = readSync(fd, chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      const newline = chunk.subarray(0, bytesRead).indexOf(10);
      if (newline !== -1) {
        parts.push(Buffer.from(chunk.subarray(0, newline)));
        break;
      }
      parts.push(Buffer.from(chunk.subarray(0, bytesRead)));
    }
  } finally {
    closeSync(fd);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    return undefined;
  }
}

export function toMs(timestamp: unknown): number {
  return typeof timestamp === "number" ? timestamp : Date.parse(String(timestamp));
}
