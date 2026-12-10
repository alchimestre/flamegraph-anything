// Hermes Agent: one SQLite database (state.db) with a sessions table and a messages table.
// Timestamps are unix seconds. Assistant rows carry tool_calls as JSON; tool rows answer them by tool_call_id.
// A delegate_task subagent is its own sessions row whose parent_session_id is the delegating session.
// No call duration or per-call usage is recorded: a model call runs from the row before it to its own row,
// a tool call from the assistant row that issued it to its tool row.

import { Database } from "bun:sqlite";
import type { Entry, Span } from "../transcript.ts";

const MS_PER_SECOND = 1000;
const RECENT_SESSIONS = 10;
const SUBAGENT_SOURCE = "subagent";
const DELEGATE_MARKER = "%_delegate_from%";

export function isHermes(db: Database): boolean {
  return Boolean(db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages'").get())
    && Boolean(db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get());
}

export function recentHermesSessions(db: Database): string {
  const rows = db
    .query("SELECT id, title, started_at FROM sessions WHERE parent_session_id IS NULL ORDER BY started_at DESC LIMIT ?")
    .all(RECENT_SESSIONS) as Entry[];
  return rows.map((row) => `${row.id}\t${new Date(row.started_at * MS_PER_SECOND).toISOString()}\t${row.title ?? ""}`).join("\n");
}

export function loadHermes(db: Database, sessionId: string, parentPath: string[] = []): Span[] {
  const session = db.query("SELECT * FROM sessions WHERE id = ?").get(sessionId) as Entry | null;
  if (!session) throw new Error(`no Hermes session ${sessionId}`);
  const name = session.title || session.id;
  const agentPath = [...parentPath, parentPath.length ? `agent:${name}` : name];
  const rows = db.query("SELECT * FROM messages WHERE session_id = ? ORDER BY timestamp, id").all(sessionId) as Entry[];
  const spans = spansOf(rows.filter((row) => row.active !== 0), `model:${session.model ?? "unknown"}`, agentPath);
  const children = db
    .query("SELECT id FROM sessions WHERE parent_session_id = ? AND (source = ? OR model_config LIKE ?) ORDER BY started_at")
    .all(sessionId, SUBAGENT_SOURCE, DELEGATE_MARKER) as Entry[];
  for (const child of children) spans.push(...loadHermes(db, child.id, agentPath));
  return spans;
}

export function spansOf(rows: Entry[], modelName: string, agentPath: string[]): Span[] {
  const spans: Span[] = [];
  const pendingTools = new Map<string, Span>();
  let previousMs = Number.NaN;
  for (const row of rows) {
    const atMs = row.timestamp * MS_PER_SECOND;
    if (row.role === "assistant") {
      const startMs = Number.isNaN(previousMs) ? atMs : previousMs;
      spans.push({ agentPath, name: modelName, startMs, durationMs: atMs - startMs, estimated: true });
      for (const call of JSON.parse(row.tool_calls || "[]")) {
        const name = `tool:${call.function?.name ?? call.name}`;
        pendingTools.set(call.id, { agentPath, name, startMs: atMs, durationMs: 0, estimated: true });
      }
    }
    const tool = row.role === "tool" ? pendingTools.get(row.tool_call_id) : undefined;
    if (tool) {
      tool.durationMs = Math.max(0, atMs - tool.startMs);
      pendingTools.delete(row.tool_call_id);
      spans.push(tool);
    }
    previousMs = atMs;
  }
  return spans;
}
