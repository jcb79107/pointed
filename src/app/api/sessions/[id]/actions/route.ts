import { z } from "zod";

import { requireCurrentUser } from "@/lib/auth";
import { apiError, assertSameOrigin } from "@/lib/http";
import {
  activateQueueItem,
  finalizeEstimate,
  finishPokerSession,
  getSessionSnapshot,
  refreshActiveIssuePreview,
  revealRound,
  revoteRound,
  setParticipantRole,
  skipActiveItem,
} from "@/lib/sessions";

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("reveal"), expectedRoundId: z.string().uuid() }),
  z.object({ action: z.literal("revote"), expectedRoundId: z.string().uuid() }),
  z.object({ action: z.literal("skip"), expectedRoundId: z.string().uuid() }),
  z.object({ action: z.literal("refresh-issue"), expectedRoundId: z.string().uuid() }),
  z.object({ action: z.literal("finish"), expectedRoundId: z.string().uuid().nullable() }),
  z.object({
    action: z.literal("activate"),
    expectedRoundId: z.string().uuid().nullable(),
    queueItemId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("finalize"),
    estimate: z.number().int().nonnegative(),
    overwrite: z.boolean().optional(),
    expectedRoundId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("participant-role"),
    expectedRoundId: z.string().uuid().nullable(),
    participantUserId: z.string().uuid(),
    role: z.enum(["facilitator", "voter", "observer"]),
    votingEnabled: z.boolean().optional(),
    addToCurrentRound: z.boolean().optional(),
  }),
]);

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOrigin(request);
    const [user, { id }] = await Promise.all([
      requireCurrentUser(),
      params,
    ]);
    const input = actionSchema.parse(await request.json());
    switch (input.action) {
      case "reveal":
        await revealRound(id, user.id, input.expectedRoundId);
        break;
      case "revote":
        await revoteRound(id, user.id, input.expectedRoundId);
        break;
      case "skip":
        await skipActiveItem(id, user.id, input.expectedRoundId);
        break;
      case "refresh-issue":
        await refreshActiveIssuePreview(id, user.id, input.expectedRoundId);
        break;
      case "finish":
        await finishPokerSession(id, user.id, input.expectedRoundId);
        break;
      case "activate":
        await activateQueueItem({
          sessionId: id,
          userId: user.id,
          expectedRoundId: input.expectedRoundId,
          queueItemId: input.queueItemId,
        });
        break;
      case "finalize":
        await finalizeEstimate({
          sessionId: id,
          userId: user.id,
          estimate: input.estimate,
          overwrite: input.overwrite,
          expectedRoundId: input.expectedRoundId,
        });
        break;
      case "participant-role":
        await setParticipantRole({
          sessionId: id,
          actorUserId: user.id,
          expectedRoundId: input.expectedRoundId,
          participantUserId: input.participantUserId,
          role: input.role,
          votingEnabled: input.votingEnabled,
          addToCurrentRound: input.addToCurrentRound,
        });
        break;
    }
    return Response.json({
      success: true,
      snapshot: await getSessionSnapshot(id, user.id),
    });
  } catch (error) {
    return apiError(error);
  }
}
