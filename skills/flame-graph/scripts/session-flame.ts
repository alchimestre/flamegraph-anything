// Turns a coding-agent session transcript, with its subagent transcripts, into folded
// stacks for flamegraph.pl or a trace-event timeline.
// Run: bun session-flame.ts <transcript> [ms|tokens|microusd|trace] [session id, for a SQLite store]

import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { isAntigravity, loadAntigravity } from "./formats/antigravity.ts";
import { isClaude, loadClaude } from "./formats/claude.ts";
import { isCodex, loadCodex } from "./formats/codex.ts";
import { isHermes, loadHermes, recentHermesSessions } from "./formats/hermes.ts";
import { isPi, loadPi } from "./formats/pi.ts";
import type { Span } from "./transcript.ts";
import { USAGE_KINDS } from "./transcript.ts";

const WEIGHTS = ["ms", "tokens", "microusd"] as const;
const MICROUSD_PER_USD = 1_000_000;
const MICROSECONDS_PER_MS = 1000;
const SQLITE_MAGIC = "SQLite format 3";

export type Weight = (typeof WEIGHTS)[number];
type Leaf = [frames: string[], value: number];

if (import.meta.main) {
  const [transcriptPath, mode = "ms", sessionId] = process.argv.slice(2);
  const modes: string[] = [...WEIGHTS, "trace"];
  if (!transcriptPath || !modes.includes(mode)) {
    console.error(`usage: bun session-flame.ts <transcript> [${modes.join("|")}] [session id]`);
    process.exit(2);
  }
  const spans = loadSpans(transcriptPath, sessionId);
  if (spans.length === 0) {
    console.error(`${transcriptPath}: no model or tool calls found`);
    process.exit(1);
  }
  const output = mode === "trace" ? JSON.stringify(trace(spans)) : fold(spans, mode as Weight);
  if (!output) {
    console.error(`${transcriptPath}: this transcript records no ${mode}`);
    process.exit(1);
  }
  process.stdout.write(output);
}

export function loadSpans(transcriptPath: string, sessionId?: string): Span[] {
  const bytes = readFileSync(transcriptPath);
  if (bytes.subarray(0, SQLITE_MAGIC.length).toString("latin1") === SQLITE_MAGIC) return loadDatabase(transcriptPath, sessionId);
  const text = bytes.toString("utf8").trimStart();
  const firstNewline = text.indexOf("\n");
  if (text.startsWith("{") && !text.includes("\n{")) {
    const document = JSON.parse(text);
    if (isAntigravity(document)) return loadAntigravity(document);
  }
  const first = JSON.parse(firstNewline === -1 ? text : text.slice(0, firstNewline));
  if (isCodex(first)) return loadCodex(transcriptPath);
  if (isClaude(first)) return loadClaude(transcriptPath);
  if (isPi(first)) return loadPi(transcriptPath);
  throw new Error(`${transcriptPath}: unknown transcript format`);
}

function loadDatabase(path: string, sessionId?: string): Span[] {
  const db = new Database(path, { readonly: true });
  try {
    if (!isHermes(db)) throw new Error(`${path}: not a Hermes state.db; export an Antigravity session with agy-reader first`);
    if (!sessionId) throw new Error(`${path}: name a session id. Recent sessions:\n${recentHermesSessions(db)}`);
    return loadHermes(db, sessionId);
  } finally {
    db.close();
  }
}

export function fold(spans: Span[], weight: Weight): string {
  const totals = new Map<string, number>();
  for (const span of spans) {
    for (const [frames, value] of leavesOf(span, weight)) {
      // flamegraph.pl splits frames on ";" and records on newlines.
      const stackFrames = [...span.agentPath, span.name, ...frames].map((frame) => frame.replace(/[;\s]+/g, " ").trim());
      const stack = stackFrames.join(";");
      totals.set(stack, (totals.get(stack) ?? 0) + value);
    }
  }
  let folded = "";
  for (const [stack, total] of totals) {
    const count = Math.round(total);
    if (count > 0) folded += `${stack} ${count}\n`;
  }
  return folded;
}

function leavesOf(span: Span, weight: Weight): Leaf[] {
  if (weight === "ms") return timeLeaves(span);
  const usage = span.usage;
  if (!usage) return [];
  if (weight === "tokens") return USAGE_KINDS.map((kind) => [[kind], usage[kind] ?? 0]);
  return USAGE_KINDS.map((kind) => [[kind], (usage.cost?.[kind] ?? 0) * MICROUSD_PER_USD]);
}

function timeLeaves(span: Span): Leaf[] {
  if (span.firstTokenMs === undefined) return [[span.detail ? [span.detail] : [], span.durationMs]];
  const generationMs = Math.max(0, span.durationMs - span.firstTokenMs);
  return [
    [["first token"], span.firstTokenMs],
    [["generation"], generationMs],
  ];
}

export function trace(spans: Span[]) {
  const originMs = spans.reduce((earliest, span) => Math.min(earliest, span.startMs), Infinity);
  const spansByAgent = Map.groupBy(spans, (span) => span.agentPath.join(" > "));
  const traceEvents: object[] = [];
  let pid = 0;
  for (const [agent, agentSpans] of spansByAgent) {
    pid += 1;
    traceEvents.push({ name: "process_name", ph: "M", pid, tid: 0, args: { name: agent } });
    const laneEndsMs: number[] = [];
    agentSpans.sort((left, right) => left.startMs - right.startMs);
    for (const span of agentSpans) {
      const tid = claimLane(laneEndsMs, span);
      const name = span.detail ? `${span.name}: ${span.detail}` : span.name;
      const ts = (span.startMs - originMs) * MICROSECONDS_PER_MS;
      const dur = span.durationMs * MICROSECONDS_PER_MS;
      const args = { interval: span.estimated ? "dispatch to result" : "measured" };
      traceEvents.push({ name, ph: "X", ts, dur, pid, tid, args });
    }
  }
  return { traceEvents };
}

// Complete events sharing a tid must not overlap, so parallel calls each take the first free lane.
function claimLane(laneEndsMs: number[], span: Span): number {
  const freeLane = laneEndsMs.findIndex((endMs) => endMs <= span.startMs);
  const lane = freeLane === -1 ? laneEndsMs.length : freeLane;
  laneEndsMs[lane] = span.startMs + span.durationMs;
  return lane;
}
