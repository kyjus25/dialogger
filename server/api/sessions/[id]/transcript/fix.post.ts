import { defineHandler, defineRouteMeta } from "nitro";
import type { FixTranscriptResponse } from "../../../../../shared/schemas/contracts";
import { fail, getSessionParam } from "../../../../lib/http";
import { finishTranscribeJob, startTranscribeJob } from "../../../../lib/jobs";
import { dialogueMapper } from "../../../../lib/mapper";
import { sessionStore } from "../../../../lib/store";

defineRouteMeta({
  openAPI: {
    tags: ["Transcript"],
    summary: "Merge fragmented turns and fix obvious speaker diarization glitches using the configured LLM",
    responses: {
      "200": {
        description: "Transcript cleaned and updated",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/FixTranscriptResponse" },
          },
        },
      },
      "400": {
        description: "LLM mode is not enabled or transcript has fewer than 2 turns",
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
      "500": {
        description: "LLM provider failed while fixing the transcript",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ErrorResponse" },
          },
        },
      },
    },
  },
});

export default defineHandler(async (event) => {
  const session = getSessionParam(event);
  if (!session) return fail(404, "Session not found");

  if (!dialogueMapper.canRunLLM()) {
    return fail(
      400,
      "Fix transcript requires an LLM model. Enable LLM Model in Settings first."
    );
  }
  if (session.turns.length < 2) {
    return fail(400, "Need at least 2 transcript turns to merge or fix.");
  }

  const startGen = sessionStore.getGeneration(session.id);
  const ctrl = startTranscribeJob(session.id);
  sessionStore.broadcast(session.id, {
    type: "mapper.status",
    status: "analyzing",
    message: `Fixing transcript (${session.turns.length} turns)…`,
  });

  try {
    const { summary, groups } = await dialogueMapper.fixTranscript(session, {
      signal: ctrl.signal,
      onProgress: ({ windowStart, windowEnd, total, progress }) => {
        sessionStore.broadcast(session.id, {
          type: "mapper.status",
          status: "analyzing",
          message:
            progress !== undefined
              ? `Fixing transcript (turns ${windowStart}–${windowEnd} of ${total})…`
              : `Fixing transcript (${total} turns)…`,
          ...(progress !== undefined ? { progress } : {}),
        });
      },
    });
    if (
      !sessionStore.getSession(session.id) ||
      sessionStore.getGeneration(session.id) !== startGen
    ) {
      return fail(409, "Session changed while fixing the transcript; please retry.");
    }
    const applied = sessionStore.applyTranscriptFixes(session.id, groups);
    if (!applied) return fail(404, "Session not found");

    return {
      ...applied,
      summary,
    } satisfies FixTranscriptResponse;
  } catch (err) {
    if (ctrl.signal.aborted) {
      return fail(409, "Transcript fix was stopped.");
    }
    return fail(500, err instanceof Error ? err.message : String(err));
  } finally {
    finishTranscribeJob(session.id, ctrl);
    sessionStore.broadcast(session.id, {
      type: "mapper.status",
      status: "idle",
    });
  }
});
