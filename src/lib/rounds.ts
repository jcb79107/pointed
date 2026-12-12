import type {
  ParticipantRole,
  QueueItemStatus,
  RoundStatus,
} from "@/lib/domain";

export const STALE_ROUND = "STALE_ROUND";

export class StaleRoundError extends Error {
  constructor() {
    super("The voting round changed. Review the current ticket before trying again.");
    this.name = "StaleRoundError";
  }
}

export function shouldAutoReveal(
  eligibleVoterIds: readonly string[],
  votedUserIds: readonly string[],
): boolean {
  if (eligibleVoterIds.length === 0) return false;
  const voted = new Set(votedUserIds);
  return eligibleVoterIds.every((userId) => voted.has(userId));
}

export function canVote(
  userId: string,
  eligibleVoterIds: readonly string[],
  status: RoundStatus,
): boolean {
  return status === "voting" && eligibleVoterIds.includes(userId);
}

export function canFacilitate(role: ParticipantRole): boolean {
  return role === "facilitator";
}

export interface VoteSummary {
  /** Median vote; the higher middle vote when the count is even. */
  median: number;
  /** Median snapped to the nearest available card at or above it. */
  estimate: number;
  min: number;
  max: number;
  unanimous: boolean;
}

/** Summarises revealed votes and suggests the team's middle estimate. */
export function summarizeVotes(
  values: readonly number[],
  availableValues: readonly number[],
): VoteSummary | null {
  if (values.length === 0 || availableValues.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const median = sorted[Math.floor(sorted.length / 2)];
  const cards = [...new Set(availableValues)].sort((left, right) => left - right);
  return {
    median,
    estimate: cards.find((value) => value >= median) ?? cards[cards.length - 1],
    min: sorted[0],
    max: sorted[sorted.length - 1],
    unanimous: sorted[0] === sorted[sorted.length - 1],
  };
}

export function nextPendingItemId(
  items: ReadonlyArray<{
    id: string;
    position: number;
    status: QueueItemStatus;
  }>,
  currentItemId: string,
): string | null {
  const current = items.find((item) => item.id === currentItemId);
  if (!current) return null;
  return (
    [...items]
      .sort((a, b) => a.position - b.position)
      .find(
        (item) =>
          item.position > current.position && item.status === "pending",
      )?.id ?? null
  );
}

export function publicVoteValue<T>(
  roundStatus: RoundStatus,
  voteValue: T,
): T | null {
  return roundStatus === "revealed" || roundStatus === "finalized"
    ? voteValue
    : null;
}

export function voteValueForViewer<T>(
  roundStatus: RoundStatus,
  viewerUserId: string,
  voterUserId: string,
  voteValue: T,
): T | null {
  return viewerUserId === voterUserId
    ? voteValue
    : publicVoteValue(roundStatus, voteValue);
}

export function shouldAddNewVoterToRound(status: RoundStatus): boolean {
  return status === "voting";
}
