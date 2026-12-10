// Checks folded stacks and the timeline built from each harness's session transcript. Run: bun test/session-flame.ts

import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spansOf } from "../skills/flame-graph/scripts/formats/pi.ts";
import { fold, loadSpans, trace } from "../skills/flame-graph/scripts/session-flame.ts";

function check(condition: unknown, label: string): void {
	if (!condition) throw new Error(`FAIL ${label}`);
	console.log(`ok ${label}`);
}

const usage = {
	input: 4,
	output: 284,
	cacheRead: 100,
	cacheWrite: 0,
	cost: { input: 0.000008, output: 0.00284, cacheRead: 0.00001, cacheWrite: 0 },
};

function modelCall(timestamp: number, duration: number, toolCalls: object[], ttft?: number) {
	const content = toolCalls.map((call) => ({ type: "toolCall", ...call }));
	return { type: "message", message: { role: "assistant", model: "m", timestamp, duration, ttft, usage, content } };
}

function toolResult(toolCallId: string, timestamp: number, wallTimeMs?: number) {
	return { type: "message", message: { role: "toolResult", toolCallId, timestamp, details: { wallTimeMs } } };
}

const parallelTools = [
	{ id: "a", name: "bash", intent: "Run; tests" },
	{ id: "b", name: "grep" },
];
const entries = [
	{ type: "session", title: "Demo" },
	modelCall(1000, 500, parallelTools, 200),
	toolResult("a", 1600, 40),
	toolResult("b", 2500),
	modelCall(2600, 100, [{ id: "c", name: "bash", intent: "Run; tests" }]),
	toolResult("c", 2800),
];
const spans = spansOf(entries, ["Demo"]);

const byTime = fold(spans, "ms").trim().split("\n");
check(byTime.includes("Demo;model:m;first token 200"), "time to first token is its own frame");
check(byTime.includes("Demo;model:m;generation 300"), "generation is the rest of the model call");
check(byTime.includes("Demo;model:m 100"), "model call without a first-token time keeps its duration");
check(byTime.includes("Demo;tool:grep 1000"), "a tool call without a recorded run time runs from dispatch to its result");
check(byTime.includes("Demo;tool:bash;Run tests 140"), "a recorded run time wins, same stack sums, a semicolon cannot split a frame");

const byCost = fold(spans, "microusd").trim().split("\n");
check(byCost.includes("Demo;model:m;output 5680"), "sub-dollar cost folds to whole micro-dollars");
check(!byCost.some((line) => line.includes("cacheWrite")), "zero-weight stacks are left out");
check(fold(spans, "tokens").includes("Demo;model:m;cacheRead 200\n"), "tokens fold per usage kind");

type TraceEvent = { name: string; ts: number; dur: number; tid: number; args: { interval: string } };
const events = trace(spans).traceEvents as TraceEvent[];
const [firstBash, secondBash] = events.filter((event) => event.name === "tool:bash: Run; tests");
const grep = events.find((event) => event.name === "tool:grep")!;
check(grep.ts === 500_000 && grep.dur === 1_000_000, "timeline is in microseconds from the first event");
check(firstBash.ts === 560_000 && firstBash.dur === 40_000, "a measured call starts its run time before its result, not at dispatch");
check(firstBash.args.interval === "measured" && grep.args.interval === "dispatch to result", "each event says how its interval was obtained");
check(firstBash.tid !== grep.tid, "overlapping calls take separate lanes");
check(secondBash.tid === grep.tid, "a lane is reused once it is free");

const sessionsDir = mkdtempSync(join(tmpdir(), "session-flame-"));
const asLines = (records: object[]) => records.map((record) => JSON.stringify(record)).join("\n");
mkdirSync(join(sessionsDir, "main", "Worker"), { recursive: true });
writeFileSync(join(sessionsDir, "main.jsonl"), asLines(entries));
writeFileSync(join(sessionsDir, "main", "Worker.jsonl"), asLines([modelCall(3000, 50, [])]));
writeFileSync(join(sessionsDir, "main", "Worker", "Worker.Leaf.jsonl"), asLines([modelCall(3100, 70, [])]));
writeFileSync(join(sessionsDir, "main", "changes.jsonl"), asLines([{ type: "change", at: 1 }]));
const nested = fold(loadSpans(join(sessionsDir, "main.jsonl")), "ms");
writeFileSync(join(sessionsDir, "torn.jsonl"), `${asLines(entries.slice(0, 2))}\n{"type":"mess`);
let tornError = "";
try {
	loadSpans(join(sessionsDir, "torn.jsonl"));
} catch (error) {
	tornError = String(error);
}
rmSync(sessionsDir, { recursive: true });
check(nested.includes("Demo;agent:Worker;model:m 50\n"), "subagent stacks sit under the session title");
check(nested.includes("Demo;agent:Worker;agent:Leaf;model:m 70\n"), "nested subagents sit under their parent");
check(!nested.includes("changes"), "a file without messages adds no stack");
check(tornError.endsWith("torn.jsonl:3: not a JSON record"), "a torn line is reported with its file and line");

const claudeDir = mkdtempSync(join(tmpdir(), "session-flame-claude-"));
const claudeRecord = (type: string, timestamp: string, message: object, extra: object = {}) => ({ type, timestamp, sessionId: "s1", message, ...extra });
const claudeUsage = { input_tokens: 2, output_tokens: 100, cache_read_input_tokens: 500, cache_creation_input_tokens: 40 };
const bashUse = { type: "tool_use", id: "t1", name: "Bash", input: { command: "sleep 1", description: "Wait a second" } };
mkdirSync(join(claudeDir, "s1", "subagents"), { recursive: true });
writeFileSync(join(claudeDir, "s1.jsonl"), asLines([
	{ type: "queue-operation", sessionId: "s1", timestamp: "2026-01-01T00:00:00.000Z" },
	claudeRecord("user", "2026-01-01T00:00:00.000Z", { role: "user", content: "go" }),
	claudeRecord("assistant", "2026-01-01T00:00:01.000Z", { id: "m1", model: "claude-x", usage: claudeUsage, content: [{ type: "thinking" }] }),
	claudeRecord("assistant", "2026-01-01T00:00:01.500Z", { id: "m1", model: "claude-x", usage: claudeUsage, content: [bashUse] }),
	claudeRecord("user", "2026-01-01T00:00:03.000Z", { role: "user", content: [{ type: "tool_result", tool_use_id: "t1" }] }),
	claudeRecord("assistant", "2026-01-01T00:00:03.400Z", { id: "m2", model: "<synthetic>", content: [] }),
]));
writeFileSync(join(claudeDir, "s1", "subagents", "agent-a1.jsonl"), asLines([
	claudeRecord("user", "2026-01-01T00:00:01.600Z", { role: "user", content: "read" }, { isSidechain: true }),
	claudeRecord("assistant", "2026-01-01T00:00:01.800Z", { id: "m3", model: "claude-y", usage: claudeUsage, content: [] }, { isSidechain: true }),
]));
writeFileSync(join(claudeDir, "s1", "subagents", "agent-a1.meta.json"), JSON.stringify({ description: "Read notes" }));
const claudeMs = fold(loadSpans(join(claudeDir, "s1.jsonl")), "ms");
const claudeTokens = fold(loadSpans(join(claudeDir, "s1.jsonl")), "tokens");
rmSync(claudeDir, { recursive: true });
check(claudeMs.includes("s1;model:claude-x 1500\n"), "claude: one response split over records is one call, timed from its request");
check(claudeMs.includes("s1;tool:Bash;Wait a second 1500\n"), "claude: a tool call runs from the record that issued it to its result");
check(claudeMs.includes("s1;agent:Read notes;model:claude-y 200\n"), "claude: a subagent file sits under the session, named by its meta description");
check(!claudeMs.includes("synthetic"), "claude: synthetic messages are not model calls");
check(claudeTokens.includes("s1;model:claude-x;cacheRead 500\n"), "claude: repeated usage of one response counts once");

const codexDir = mkdtempSync(join(tmpdir(), "session-flame-codex-"));
const codexDay = join(codexDir, "sessions", "2026", "01", "02");
const codexLine = (timestamp: string, type: string, payload: object) => ({ timestamp, type, payload });
const codexUsage = { input_tokens: 1200, cached_input_tokens: 800, cache_write_input_tokens: 0, output_tokens: 90 };
const tokenCount = (timestamp: string) => codexLine(timestamp, "event_msg", { type: "token_count", info: { last_token_usage: codexUsage } });
const execEnd = { type: "exec_command_end", call_id: "c1", duration: { secs: 1, nanos: 500_000_000 }, completed_at_ms: Date.parse("2026-01-02T10:00:03.900Z") };
mkdirSync(codexDay, { recursive: true });
writeFileSync(join(codexDay, "rollout-parent.jsonl"), asLines([
	codexLine("2026-01-02T10:00:00.000Z", "session_meta", { id: "thread-parent-1", source: "cli" }),
	codexLine("2026-01-02T10:00:00.000Z", "turn_context", { model: "gpt-x" }),
	codexLine("2026-01-02T10:00:00.000Z", "event_msg", { type: "task_started" }),
	tokenCount("2026-01-02T10:00:02.000Z"),
	codexLine("2026-01-02T10:00:02.000Z", "response_item", { type: "function_call", name: "shell_command", call_id: "c1" }),
	codexLine("2026-01-02T10:00:04.000Z", "event_msg", execEnd),
	codexLine("2026-01-02T10:00:04.000Z", "response_item", { type: "function_call_output", call_id: "c1", output: "ok" }),
	tokenCount("2026-01-02T10:00:05.000Z"),
]));
writeFileSync(join(codexDay, "rollout-child.jsonl"), asLines([
	codexLine("2026-01-02T10:00:01.000Z", "session_meta", { id: "thread-child-1", parent_thread_id: "thread-parent-1", agent_nickname: "scout" }),
	codexLine("2026-01-02T10:00:01.000Z", "turn_context", { model: "gpt-y" }),
	codexLine("2026-01-02T10:00:01.000Z", "event_msg", { type: "task_started" }),
	tokenCount("2026-01-02T10:00:01.300Z"),
]));
const codexSpans = loadSpans(join(codexDay, "rollout-parent.jsonl"));
rmSync(codexDir, { recursive: true });
const codexMs = fold(codexSpans, "ms");
check(codexMs.includes("codex thread-p;model:gpt-x 3000\n"), "codex: each token_count closes a model call timed from its request");
check(codexMs.includes("codex thread-p;tool:shell_command 1500\n"), "codex: exec_command_end's run time wins over dispatch to output");
check(codexMs.includes("codex thread-p;agent:scout;model:gpt-y 300\n"), "codex: a child rollout naming this thread as parent nests under it");
check(fold(codexSpans, "tokens").includes("codex thread-p;model:gpt-x;input 800\n"), "codex: cached input is not counted twice as input");

const hermesDir = mkdtempSync(join(tmpdir(), "session-flame-hermes-"));
const hermesPath = join(hermesDir, "state.db");
const hermesDb = new Database(hermesPath);
hermesDb.run("CREATE TABLE sessions (id TEXT, title TEXT, model TEXT, parent_session_id TEXT, source TEXT, model_config TEXT, started_at REAL)");
hermesDb.run("CREATE TABLE messages (id INTEGER, session_id TEXT, role TEXT, tool_calls TEXT, tool_call_id TEXT, timestamp REAL, active INTEGER)");
hermesDb.run("INSERT INTO sessions VALUES ('h1', 'Fix login', 'sonnet', NULL, 'cli', '{}', 100), ('h2', NULL, 'haiku', 'h1', 'subagent', '{}', 103)");
const hermesCalls = JSON.stringify([{ id: "k1", type: "function", function: { name: "terminal", arguments: "{}" } }]);
hermesDb.run(`INSERT INTO messages VALUES (1, 'h1', 'user', NULL, NULL, 100, 1), (2, 'h1', 'assistant', ?, NULL, 102, 1),
	(3, 'h1', 'tool', NULL, 'k1', 102.5, 1), (4, 'h1', 'assistant', NULL, NULL, 104, 0), (5, 'h2', 'user', NULL, NULL, 103, 1),
	(6, 'h2', 'assistant', NULL, NULL, 103.25, 1)`, [hermesCalls]);
hermesDb.close();
const hermesMs = fold(loadSpans(hermesPath, "h1"), "ms");
let hermesMissing = "";
try {
	loadSpans(hermesPath);
} catch (error) {
	hermesMissing = String(error);
}
rmSync(hermesDir, { recursive: true });
check(hermesMs.includes("Fix login;model:sonnet 2000\n") && hermesMs.includes("Fix login;tool:terminal 500\n"), "hermes: model and tool rows become calls");
check(!hermesMs.includes("Fix login;model:sonnet 3500"), "hermes: archived rows are not counted");
check(hermesMs.includes("Fix login;agent:h2;model:haiku 250\n"), "hermes: a delegated session nests under its parent");
check(hermesMissing.includes("h1"), "hermes: without a session id the recent sessions are listed");

const agyDir = mkdtempSync(join(tmpdir(), "session-flame-agy-"));
const step = (type: string, createdAt: string, extra: object = {}) => ({ type: `CORTEX_STEP_TYPE_${type}`, metadata: { createdAt }, ...extra });
const trajectory = { cascadeId: "22222222-2222", steps: [
	step("USER_INPUT", "2026-01-01T00:00:00.000000000Z"),
	step("PLANNER_RESPONSE", "2026-01-01T00:00:04.000000000Z"),
	step("RUN_COMMAND", "2026-01-01T00:00:09.000000000Z", { runCommand: { commandLine: "go test" } }),
	step("PLANNER_RESPONSE", "2026-01-01T00:00:15.000000000Z"),
] };
writeFileSync(join(agyDir, "trajectory.json"), JSON.stringify(trajectory, null, 2));
const agyMs = fold(loadSpans(join(agyDir, "trajectory.json")), "ms");
rmSync(agyDir, { recursive: true });
check(agyMs.includes("antigravity 22222222;model 5000\n"), "antigravity: a planner step runs until the next step");
check(agyMs.includes("antigravity 22222222;tool:run_command;go test 6000\n"), "antigravity: a tool step is named by its type and command");

console.log("\nall session-flame checks passed");
