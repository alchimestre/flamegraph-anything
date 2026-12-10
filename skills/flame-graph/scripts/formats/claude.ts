// Claude Code: "assistant" and "user" records. One API response is split over several assistant records
// sharing message.id, each repeating the usage. Tool results arrive as user records holding tool_result parts.
// Subagents live in <transcript stem>/subagents/agent-<id>.jsonl beside a .meta.json; older versions write
// them into the parent file as isSidechain records.
// No call duration is recorded: a model call runs from its request (the last user record) to its last record,
// a tool call from the record that issued it to its result.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { type Entry, type Span, type Usage, readJsonl, toMs } from "../transcript.ts";

const TRANSCRIPT_SUFFIX = ".jsonl";
const SUBAGENT_PREFIX = "agent-";
const SYNTHETIC_MODEL = "<synthetic>";
const SIDECHAIN_LABEL = "agent:sidechain";

export function isClaude(first: Entry): boolean {
  return !("payload" in first) && (typeof first.sessionId === "string" || "leafUuid" in first);
}

export function loadClaude(transcriptPath: string, parentPath: string[] = [], label?: string): Span[] {
  const entries = readJsonl(transcriptPath);
  const title = entries.find((entry) => entry.type === "summary")?.summary;
  const agentPath = [...parentPath, label ?? title ?? basename(transcriptPath, TRANSCRIPT_SUFFIX)];
  const spans = [
    ...spansOf(entries.filter((entry) => !entry.isSidechain || parentPath.length), agentPath),
    ...spansOf(parentPath.length ? [] : entries.filter((entry) => entry.isSidechain), [...agentPath, SIDECHAIN_LABEL]),
  ];
  const subagentDir = join(transcriptPath.slice(0, -TRANSCRIPT_SUFFIX.length), "subagents");
  if (!existsSync(subagentDir)) return spans;
  for (const file of readdirSync(subagentDir)) {
    if (!file.startsWith(SUBAGENT_PREFIX) || !file.endsWith(TRANSCRIPT_SUFFIX)) continue;
    const path = join(subagentDir, file);
    spans.push(...loadClaude(path, agentPath, `agent:${subagentName(path)}`));
  }
  return spans;
}

function subagentName(path: string): string {
  const metaPath = path.slice(0, -TRANSCRIPT_SUFFIX.length) + ".meta.json";
  const id = basename(path, TRANSCRIPT_SUFFIX).slice(SUBAGENT_PREFIX.length);
  if (!existsSync(metaPath)) return id;
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  return meta.description ?? meta.agentType ?? id;
}

export function spansOf(entries: Entry[], agentPath: string[]): Span[] {
  const spans: Span[] = [];
  const models = new Map<string, Span>();
  const pendingTools = new Map<string, Span>();
  let requestMs = Number.NaN;
  for (const entry of entries) {
    const atMs = toMs(entry.timestamp);
    const content = Array.isArray(entry.message?.content) ? entry.message.content : [];
    if (entry.type === "user") {
      requestMs = atMs;
      for (const part of content) closeTool(part, atMs, entry.toolUseResult, pendingTools, spans);
      continue;
    }
    if (entry.type !== "assistant" || entry.message?.model === SYNTHETIC_MODEL) continue;
    const model = modelSpan(entry, atMs, requestMs, agentPath, models, spans);
    requestMs = Math.max(requestMs, model.startMs + model.durationMs);
    for (const part of content) {
      if (part.type !== "tool_use") continue;
      const detail = part.input?.description;
      pendingTools.set(part.id, { agentPath, name: `tool:${part.name}`, detail, startMs: atMs, durationMs: 0, estimated: true });
    }
  }
  return spans;
}

function modelSpan(entry: Entry, atMs: number, requestMs: number, agentPath: string[], models: Map<string, Span>, spans: Span[]): Span {
  const id = entry.message.id ?? entry.uuid;
  const usage = usageOf(entry.message.usage);
  const known = models.get(id);
  if (known) {
    known.durationMs = atMs - known.startMs;
    known.usage = usage;
    return known;
  }
  const startMs = Number.isNaN(requestMs) ? atMs : requestMs;
  const span: Span = { agentPath, name: `model:${entry.message.model}`, startMs, durationMs: atMs - startMs, estimated: true, usage };
  models.set(id, span);
  spans.push(span);
  return span;
}

function closeTool(part: Entry, atMs: number, result: Entry | undefined, pendingTools: Map<string, Span>, spans: Span[]): void {
  if (part.type !== "tool_result") return;
  const tool = pendingTools.get(part.tool_use_id);
  if (!tool) return;
  pendingTools.delete(part.tool_use_id);
  const measuredMs = result?.durationMs;
  if (typeof measuredMs === "number") {
    tool.durationMs = measuredMs;
    tool.startMs = atMs - measuredMs;
    tool.estimated = false;
  } else {
    tool.durationMs = Math.max(0, atMs - tool.startMs);
  }
  spans.push(tool);
}

function usageOf(usage: Entry | undefined): Usage | undefined {
  if (!usage) return undefined;
  return {
    input: usage.input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheWrite: usage.cache_creation_input_tokens ?? 0,
  };
}
