// Google Antigravity stores conversations as SQLite with protobuf payloads. The input here is the JSON
// trajectory written by `agy-reader export-offline --format=json <session>.db`: a steps array where each step
// has a type and metadata.createdAt, and nothing else about timing.
// A planner response is a model call; every other step after it is a tool call. Each step runs until the
// next step starts, so every interval is an estimate and the last step has no width.

import { type Entry, type Span, toMs } from "../transcript.ts";

const STEP_PREFIX = "CORTEX_STEP_TYPE_";
const MODEL_STEP = "PLANNER_RESPONSE";
const USER_STEP = "USER_INPUT";
const ID_PREVIEW_LENGTH = 8;

export function isAntigravity(trajectory: Entry): boolean {
  return Array.isArray(trajectory.steps) && ("cascadeId" in trajectory || "trajectoryId" in trajectory);
}

export function loadAntigravity(trajectory: Entry): Span[] {
  const id = String(trajectory.cascadeId ?? trajectory.trajectoryId);
  const agentPath = [`antigravity ${id.slice(0, ID_PREVIEW_LENGTH)}`];
  const steps = trajectory.steps.filter((step: Entry) => step.metadata?.createdAt);
  const spans: Span[] = [];
  for (const [index, step] of steps.entries()) {
    const kind = String(step.type).replace(STEP_PREFIX, "");
    if (kind === USER_STEP) continue;
    const startMs = toMs(step.metadata.createdAt);
    const next = steps[index + 1];
    const durationMs = next ? toMs(next.metadata.createdAt) - startMs : 0;
    const name = kind === MODEL_STEP ? "model" : `tool:${kind.toLowerCase()}`;
    const detail = step.codeAction?.description ?? step.runCommand?.commandLine;
    spans.push({ agentPath, name, detail, startMs, durationMs, estimated: true });
  }
  return spans;
}
