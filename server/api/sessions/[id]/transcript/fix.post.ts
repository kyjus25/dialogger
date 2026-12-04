import { defineHandler, defineRouteMeta } from "nitro";
import type { FixTranscriptResponse } from "../../../../../shared/schemas/contracts";
import { fail, getSessionParam } from "../../../../lib/http";
import { finishTranscribeJob, isCurrentJob, startTranscribeJob } from "../../../../lib/jobs";
import { dialogueMapper, mergeConsecutiveSpeakerTurns } from "../../../../lib/mapper";
import { sessionStore } from "../../../../lib/store";

defineRouteMeta({
  openAPI: {
    tags: ["Transcript"],
    summary: "Merge consecutive speaker turns immediately and fix diarization glitches via LLM",
    responses: {
      "200": {
        description: "Consecutive same-speaker turns merged immediately; background LLM diarization pass runs over SSE when applicable",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/FixTranscriptResponse" },
          },
        },
      },
      "400": {
        description: "Transcript has fewer than 2 turns",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ErrorResponse" },
          },
        },
      },
      "401": {
        description: "Missing or invalid API key (only when DIALOGGER_API_KEY or DIALOGGER_OWNER_KEY is set)",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ErrorResponse" },
          },
        },
      },
      "404": {
        description: "Session not found",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ErrorResponse" },
          },
        },
      },
    },
  },
});

async function runProgressiveDiarizationFix(
  sessionId: string,
  ctrl: AbortController,
  startGen: number,
  initialMergedCount: number
): Promise<void> {
  const WINDOW_SIZE = 20;
  let totalMerged = initialMergedCount;
  let totalReassigned = 0;

  try {
    let startIdx = 0;
    while (isCurrentJob(sessionId, ctrl)) {
      const cur = sessionStore.getSession(sessionId);
      if (!cur || sessionStore.getGeneration(sessionId) !== startGen) return;

      const turns = cur.turns;
      if (startIdx >= turns.length) break;
      const slice = turns.slice(startIdx, startIdx + WINDOW_SIZE);
      if (slice.length < 2) break;

      const isLastWindow = startIdx + slice.length >= turns.length;
      const anchorTurnId =
        !isLastWindow && slice.length >= 2 ? slice[slice.length - 2].id : null;

      const windowSpeakers = new Set(slice.map((t) => t.speakerId));
      if (windowSpeakers.size >= 2) {
        const windowStart = startIdx + 1;
        const windowEnd = Math.min(turns.length, startIdx + slice.length);
        sessionStore.broadcast(sessionId, {
          type: "mapper.status",
          status: "analyzing",
          message:
            turns.length > WINDOW_SIZE
              ? `Fixing speaker splits (turns ${windowStart}–${windowEnd} of ${turns.length})…`
              : `Fixing speaker splits (${turns.length} turns)…`,
          ...(turns.length > WINDOW_SIZE
            ? { progress: startIdx / turns.length }
            : {}),
        });

        const { reassignments } = await dialogueMapper.detectDiarizationFixesForWindow(
          cur,
          slice,
          ctrl.signal
        );

        if (!isCurrentJob(sessionId, ctrl)) break;
        const latest = sessionStore.getSession(sessionId);
        if (!latest || sessionStore.getGeneration(sessionId) !== startGen) return;

        if (reassignments.size > 0) {
          const validSpeakers = new Set(latest.speakers.map((s) => s.id));
          const groups = mergeConsecutiveSpeakerTurns(
            latest.turns,
            reassignments,
            validSpeakers
          );
          const applied = sessionStore.applyTranscriptFixes(sessionId, groups);
          if (applied) {
            totalMerged += applied.mergedCount;
            totalReassigned += applied.reassignedCount;
            if (anchorTurnId) {
              const mappedAnchor = applied.replacedBy.get(anchorTurnId) ?? anchorTurnId;
              const nextIdx = applied.session.turns.findIndex((t) => t.id === mappedAnchor);
              startIdx = nextIdx > startIdx ? nextIdx : startIdx + Math.max(1, slice.length - 2);
              continue;
            }
          }
        }
      }

      if (isLastWindow || !anchorTurnId) break;
      const latest = sessionStore.getSession(sessionId);
      if (!latest) return;
      const nextIdx = latest.turns.findIndex((t) => t.id === anchorTurnId);
      startIdx = nextIdx > startIdx ? nextIdx : startIdx + Math.max(1, slice.length - 2);
    }

    const stopped = ctrl.signal.aborted;
    const summaryMessage =
      totalMerged > 0 || totalReassigned > 0
        ? `${stopped ? "Stopped early — kept" : "Fixed transcript:"} ${totalMerged} merged turn${totalMerged === 1 ? "" : "s"}${
            totalReassigned > 0
              ? ` and ${totalReassigned} speaker fix${totalReassigned === 1 ? "" : "es"}`
              : ""
          }.`
        : stopped
          ? "Transcript fix stopped."
          : "Transcript already looked clean — no merges or speaker fixes needed.";

    sessionStore.broadcast(sessionId, {
      type: "mapper.status",
      status: "idle",
      message: summaryMessage,
    });
  } catch (err) {
    if (ctrl.signal.aborted) {
      sessionStore.broadcast(sessionId, {
        type: "mapper.status",
        status: "idle",
        message:
          totalMerged > 0 || totalReassigned > 0
            ? `Stopped early — kept ${totalMerged} merged turn${totalMerged === 1 ? "" : "s"}${totalReassigned > 0 ? ` and ${totalReassigned} speaker fix${totalReassigned === 1 ? "" : "es"}` : ""}.`
            : "Transcript fix stopped.",
      });
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[transcript/fix] background error:", msg);
    sessionStore.broadcast(sessionId, {
      type: "mapper.status",
      status: "error",
      message:
        totalMerged > 0 || totalReassigned > 0
          ? `${msg} (Kept ${totalMerged} merged turn${totalMerged === 1 ? "" : "s"} so far.)`
          : msg,
    });
  } finally {
    finishTranscribeJob(sessionId, ctrl);
  }
}

export default defineHandler(async (event) => {
  const session = getSessionParam(event);
  if (!session) return fail(404, "Session not found");

  if (session.turns.length < 2) {
    return fail(400, "Need at least 2 transcript turns to merge or fix.");
  }

  // Phase 1 (instant): deterministically merge all consecutive same-speaker turns immediately
  const validSpeakers = new Set(session.speakers.map((s) => s.id));
  const initialGroups = mergeConsecutiveSpeakerTurns(
    session.turns,
    new Map(),
    validSpeakers
  );
  const applied = sessionStore.applyTranscriptFixes(session.id, initialGroups);
  if (!applied) return fail(404, "Session not found");

  const { replacedBy: _replacedBy, ...result } = applied;

  // Phase 2 (background over SSE): if LLM is enabled and >= 2 speakers remain, fix diarization glitches window by window
  const distinctSpeakers = new Set(result.session.turns.map((t) => t.speakerId));
  const runLlmPass =
    dialogueMapper.canRunLLM() &&
    distinctSpeakers.size >= 2 &&
    result.session.turns.length >= 2;

  if (runLlmPass) {
    const startGen = sessionStore.getGeneration(session.id);
    const ctrl = startTranscribeJob(session.id);
    sessionStore.broadcast(session.id, {
      type: "mapper.status",
      status: "analyzing",
      message: `Fixing speaker splits (${result.session.turns.length} turns)…`,
    });
    void runProgressiveDiarizationFix(
      session.id,
      ctrl,
      startGen,
      result.mergedCount
    );
  }

  return {
    ...result,
    inProgress: runLlmPass,
    summary: runLlmPass
      ? result.mergedCount > 0
        ? `Merged ${result.mergedCount} consecutive turn(s); checking speaker splits with LLM…`
        : "Checking speaker splits with LLM…"
      : result.mergedCount > 0
        ? `Merged ${result.mergedCount} consecutive same-speaker turn(s).`
        : "Transcript already looked clean.",
  } satisfies FixTranscriptResponse;
});
