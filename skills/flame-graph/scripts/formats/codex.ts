// Codex CLI rollout files: {timestamp, type, payload} lines. turn_context carries the model, each
// event_msg token_count closes one model call, response_item function_call / function_call_output bracket
// a tool call, and event_msg exec_command_end records a shell command's own run time.
// Subagents are separate rollout files under the same sessions tree whose session_meta names this
// thread as parent_thread_id.
// No model call duration is recorded: a call runs from its request (turn start or last tool output) to its token_count.

import { readdirSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { type Entry, type Span, type Usage, readFirstRecord, readJsonl, toMs } from "../transcript.ts";

const TRANSCRIPT_SUFFIX = ".jsonl";
const SESSIONS_DIR = "sessions";
const MS_PER_SECOND = 1000;
const NANOS_PER_MS = 1_000_000;
const ID_PREVIEW_LENGTH = 8;

export function isCodex(first: Entry): boolean {
  return "payload" in first && typeof first.type === "string" && typeof first.timestamp === "string";
}

export function loadCodex(transcriptPath: string, parentPath: string[] = []): Span[] {
  const entries = readJsonl(transcriptPath);
  const meta = entries.find((entry) => entry.type === "session_meta")?.payload ?? {};
  const agentPath = [...parentPath, labelOf(meta, parentPath, transcriptPath)];
  const spans = spansOf(entries, agentPath);
  if (!meta.id) return spans;
  for (const child of childRollouts(transcriptPath, meta.id)) spans.push(...loadCodex(child, agentPath));
  return spans;
}

function labelOf(meta: Entry, parentPath: string[], transcriptPath: string): string {
  if (!parentPath.length) return meta.id ? `codex ${String(meta.id).slice(0, ID_PREVIEW_LENGTH)}` : basename(transcriptPath, TRANSCRIPT_SUFFIX);
  const spawn = meta.source?.subagent?.thread_spawn ?? {};
  return `agent:${meta.agent_nickname ?? spawn.agent_nickname ?? meta.agent_role ?? spawn.agent_role ?? meta.id}`;
}

function childRollouts(transcriptPath: string, threadId: string): string[] {
  const parts = transcriptPath.split(sep);
  const sessionsIndex = parts.lastIndexOf(SESSIONS_DIR);
  const root = sessionsIndex === -1 ? dirname(transcriptPath) : parts.slice(0, sessionsIndex + 1).join(sep);
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(TRANSCRIPT_SUFFIX));
  const childOf = (path: string) => {
    const meta = readFirstRecord(path)?.payload ?? {};
    return (meta.parent_thread_id ?? meta.source?.subagent?.thread_spawn?.parent_thread_id) === threadId;
  };
  return files.map((file) => join(root, file)).filter(childOf);
}

export function spansOf(entries: Entry[], agentPath: string[]): Span[] {
  const spans: Span[] = [];
  const pendingTools = new Map<string, Span>();
  let model = "unknown";
  let requestMs = Number.NaN;
  for (const { timestamp, type, payload } of entries) {
    const atMs = toMs(timestamp);
    if (type === "turn_context" && payload?.model) model = payload.model;
    if (type === "response_item") requestMs = toolEvent(payload, atMs, agentPath, pendingTools, spans) ?? requestMs;
    if (type !== "event_msg") continue;
    if (payload.type === "task_started" || payload.type === "turn_started" || payload.type === "user_message") requestMs = atMs;
    if (payload.type === "exec_command_end") measureTool(payload, pendingTools);
    if (payload.type !== "token_count" || !payload.info?.last_token_usage) continue;
    const startMs = Number.isNaN(requestMs) ? atMs : requestMs;
    const usage = usageOf(payload.info.last_token_usage);
    spans.push({ agentPath, name: `model:${model}`, startMs, durationMs: atMs - startMs, estimated: true, usage });
    requestMs = atMs;
  }
  return spans;
}

// Returns the time a tool output was handed back, which is when the next model request starts.
function toolEvent(payload: Entry, atMs: number, agentPath: string[], pendingTools: Map<string, Span>, spans: Span[]): number | undefined {
  if (payload.type === "function_call" || payload.type === "custom_tool_call" || payload.type === "local_shell_call") {
    const name = `tool:${payload.name ?? payload.type}`;
    pendingTools.set(payload.call_id, { agentPath, name, startMs: atMs, durationMs: 0, estimated: true });
    return undefined;
  }
  if (payload.type !== "function_call_output" && payload.type !== "custom_tool_call_output") return undefined;
  const tool = pendingTools.get(payload.call_id);
  if (!tool) return atMs;
  pendingTools.delete(payload.call_id);
  if (tool.estimated) tool.durationMs = Math.max(0, atMs - tool.startMs);
  spans.push(tool);
  return atMs;
}

function measureTool(payload: Entry, pendingTools: Map<string, Span>): void {
  const tool = pendingTools.get(payload.call_id);
  const durationMs = durationOf(payload.duration);
  if (!tool || durationMs === undefined) return;
  tool.durationMs = durationMs;
  tool.startMs = typeof payload.completed_at_ms === "number" ? payload.completed_at_ms - durationMs : tool.startMs;
  tool.estimated = false;
}

function durationOf(duration: unknown): number | undefined {
  if (typeof duration === "number") return duration;
  if (duration && typeof duration === "object" && "secs" in duration) {
    const { secs, nanos = 0 } = duration as { secs: number; nanos?: number };
    return secs * MS_PER_SECOND + nanos / NANOS_PER_MS;
  }
  return undefined;
}

// input_tokens includes the cached part.
function usageOf(usage: Entry): Usage {
  const cacheRead = usage.cached_input_tokens ?? 0;
  return {
    input: Math.max(0, (usage.input_tokens ?? 0) - cacheRead),
    output: usage.output_tokens ?? 0,
    cacheRead,
    cacheWrite: usage.cache_write_input_tokens ?? 0,
  };
}
