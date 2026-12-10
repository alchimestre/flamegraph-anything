// pi and omp: a "session" header, then "message" entries whose message is an assistant turn or a toolResult.
// omp keeps subagents in <transcript stem>/<Name>.jsonl, nested the same way below each subagent.

import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { type Entry, type Span, readJsonl } from "../transcript.ts";

const TRANSCRIPT_SUFFIX = ".jsonl";

export function isPi(first: Entry): boolean {
  return first.type === "session" || first.type === "title" || (first.type === "message" && typeof first.message?.role === "string");
}

export function loadPi(transcriptPath: string, parentPath: string[] = []): Span[] {
  const entries = readJsonl(transcriptPath);
  const agentName = basename(transcriptPath, TRANSCRIPT_SUFFIX).split(".").at(-1) as string;
  const sessionTitle = entries.find((entry) => (entry.type === "title" || entry.type === "session") && entry.title)?.title;
  const label = parentPath.length ? `agent:${agentName}` : sessionTitle || agentName;
  const agentPath = [...parentPath, label];
  const spans = spansOf(entries, agentPath);

  const subagentDir = transcriptPath.slice(0, -TRANSCRIPT_SUFFIX.length);
  if (!existsSync(subagentDir)) return spans;
  const subagentFiles = readdirSync(subagentDir).filter((file) => file.endsWith(TRANSCRIPT_SUFFIX));
  for (const file of subagentFiles) spans.push(...loadPi(join(subagentDir, file), agentPath));
  return spans;
}

export function spansOf(entries: Entry[], agentPath: string[]): Span[] {
  const spans: Span[] = [];
  const pendingTools = new Map<string, Span>();
  for (const { type, message } of entries) {
    if (type !== "message" || !message) continue;
    if (message.role === "assistant") spans.push(modelSpan(message, agentPath, pendingTools));
    if (message.role !== "toolResult") continue;
    const tool = pendingTools.get(message.toolCallId);
    if (!tool) continue;
    closeTool(tool, message);
    spans.push(tool);
  }
  return spans;
}

// Without a recorded run time the interval is dispatch to result, which includes time queued behind other calls.
function closeTool(tool: Span, result: Entry): void {
  const measuredMs = result.durationMs ?? result.details?.wallTimeMs;
  if (typeof measuredMs !== "number") {
    tool.durationMs = Math.max(0, result.timestamp - tool.startMs);
    tool.estimated = true;
    return;
  }
  tool.durationMs = measuredMs;
  tool.startMs = result.timestamp - measuredMs;
}

function modelSpan(message: Entry, agentPath: string[], pendingTools: Map<string, Span>): Span {
  const durationMs = message.duration ?? message.durationMs ?? 0;
  const toolStartMs = message.timestamp + durationMs;
  for (const part of message.content ?? []) {
    if (part.type !== "toolCall") continue;
    const detail = part.intent ?? part.arguments?.description;
    pendingTools.set(part.id, { agentPath, name: `tool:${part.name}`, detail, startMs: toolStartMs, durationMs: 0 });
  }
  return {
    agentPath,
    name: `model:${message.model}`,
    startMs: message.timestamp,
    durationMs,
    firstTokenMs: message.ttft,
    usage: message.usage,
  };
}
