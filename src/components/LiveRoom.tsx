/* eslint-disable @next/next/no-img-element */
"use client";

import { ElapsedTimer } from "./ElapsedTimer";
import { SessionSummary, groomingOutcomeLabel } from "./SessionSummary";

import { FeedbackButton } from "@/components/FeedbackButton";

import type Pusher from "pusher-js";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  CircleDot,
  CirclePlus,
  Copy,
  Ellipsis,
  ExternalLink,
  Eye,
  Keyboard,
  Link2,
  LoaderCircle,
  PauseCircle,
  RefreshCw,
  Search,
  SkipForward,
  Trash2,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import type React from "react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

import { Brand, PointedMark } from "@/components/Brand";
import { SlackInviteButton } from "@/components/SlackInviteButton";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { requestJson } from "@/lib/client-request";
import { LINEAR_ACCESS_UNAVAILABLE } from "@/lib/access-errors";
import type {
  LinearIssueSummary,
  ParticipantRole,
  SessionParticipant,
  SessionSnapshot,
  VoteValue,
} from "@/lib/domain";
import { voteLabel } from "@/lib/estimates";
import {
  extractFigmaUrls,
  figmaEmbedUrl,
  figmaPreviewTitle,
  isFigmaUrl,
} from "@/lib/figma";
import { STALE_ROUND, nextPendingItemId, summarizeVotes } from "@/lib/rounds";
import { shouldClearRoom } from "@/lib/room-access";
import { accumulatedElapsedSeconds } from "@/lib/timing";

interface LiveRoomProps {
  initialSnapshot: SessionSnapshot;
  demoMode?: boolean;

}

interface RoomApiResponse {
  error?: string;
  code?: string;
  snapshot?: SessionSnapshot;
}


function initials(name: string) {
  return name
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function proxiedLinearMediaUrl(source?: string) {
  if (!source?.startsWith("https://")) return "";
  return `/api/linear/media?url=${encodeURIComponent(source)}`;
}

function localVote(
  snapshot: SessionSnapshot,
  userId: string,
  value: VoteValue,
): SessionSnapshot {
  const participants = snapshot.participants.map((person) =>
    person.id === userId
      ? { ...person, hasVoted: true, vote: value, signal: null }
      : person,
  );
  const allVoted =
    snapshot.round?.eligibleVoterIds.every(
      (id) => participants.find((person) => person.id === id)?.hasVoted,
    ) ?? false;
  const revealedParticipants = participants.map((person, index) =>
    snapshot.round?.eligibleVoterIds.includes(person.id)
      ? {
          ...person,
          vote: person.vote ?? ([1, 2, 4, 4][index] as VoteValue),
        }
      : { ...person, hasVoted: false, vote: null },
  );
  return {
    ...snapshot,
    participants: allVoted
      ? revealedParticipants
      : participants.map((person) => ({
          ...person,
          vote: person.id === userId ? person.vote : null,
        })),
    round: snapshot.round
      ? {
          ...snapshot.round,
          status: allVoted ? "revealed" : "voting",
          revealedAt: allVoted ? new Date().toISOString() : null,
        }
      : null,
  };
}

function optimisticVote(
  snapshot: SessionSnapshot,
  userId: string,
  value: VoteValue,
): SessionSnapshot {
  return {
    ...snapshot,
    participants: snapshot.participants.map((person) =>
      person.id === userId
        ? { ...person, hasVoted: true, vote: value, signal: null }
        : person,
    ),
  };
}

function localRound(
  snapshot: SessionSnapshot,
  queueItemId: string,
): NonNullable<SessionSnapshot["round"]> {
  return {
    id: `demo-round-${queueItemId}`,
    number: 1,
    status: "voting",
    eligibleVoterIds: snapshot.participants
      .filter((person) => person.votingEnabled)
      .map((person) => person.id),
    estimateAtStart:
      snapshot.queue.find((item) => item.id === queueItemId)?.currentEstimate ??
      null,
    revealedAt: null,
    createdAt: new Date().toISOString(),
  };
}

export function LiveRoom(props: LiveRoomProps) {
  const [accessEnded, setAccessEnded] = useState(false);
  const onAccessDenied = useCallback(() => setAccessEnded(true), []);
  const accessTitle = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (accessEnded) accessTitle.current?.focus();
  }, [accessEnded]);

  if (accessEnded) {
    return (
      <main className="auth-shell">
        <section className="join-card" aria-labelledby="room-access-title">
          <Brand />
          <div role="alert">
            <h1 id="room-access-title" ref={accessTitle} tabIndex={-1}>Room access ended</h1>
            <p>Your sign-in or Linear team access changed. The room has been cleared from this screen.</p>
          </div>
          <a className="button button-primary" href={`/sessions/${props.initialSnapshot.id}`}>
            Check access again
          </a>
          <Link className="button" href="/sessions">Back to sessions</Link>
        </section>
      </main>
    );
  }

  return <LiveRoomContent {...props} onAccessDenied={onAccessDenied} />;
}

function LiveRoomContent({
  initialSnapshot,
  demoMode = false,
  onAccessDenied,
}: LiveRoomProps & { onAccessDenied: () => void }) {
  const router = useRouter();
  const accessEnded = useRef(false);
  const checkRoomAccess = useCallback((response: Response, data: unknown) => {
    if (shouldClearRoom(response.status, data)) {
      accessEnded.current = true;
      onAccessDenied();
    }
    // Do not let a late successful request restore data after confirmed denial.
    if (accessEnded.current) throw new Error("Room access ended");
  }, [onAccessDenied]);
  const requestRoomJson = useCallback(async <T,>(
    input: RequestInfo | URL,
    init: RequestInit = {},
    timeoutMs?: number,
  ) => {
    if (accessEnded.current) throw new Error("Room access ended");
    const result = await requestJson<T>(input, init, timeoutMs);
    checkRoomAccess(result.response, result.data);
    return result;
  }, [checkRoomAccess]);
  const [roomSnapshot, setSnapshot] = useState(initialSnapshot);
  const [openMenu, setOpenMenu] = useState<"agenda" | "more" | "team" | null>(null);
  const [managingRoles, setManagingRoles] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  // Demo role navigation changes the viewer, not the simulated session.
  const snapshot = demoMode ? {
    ...roomSnapshot,
    currentUserId: initialSnapshot.currentUserId,
    currentUserRole: initialSnapshot.currentUserRole,
  } : roomSnapshot;
  const [busy, setBusy] = useState(false);
  const [browsingId, setBrowsingId] = useState<string | null>(null);
  const [previewItem, setPreviewItem] = useState<SessionSnapshot["queue"][number] | null>(null);
  const [conflict, setConflict] = useState<{ action: string; payload: Record<string, unknown>; message: string } | null>(null);
  const [refreshingIssue, setRefreshingIssue] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<
    "connected" | "reconnecting" | "offline" | "access-unavailable"
  >("connected");
  const [copied, setCopied] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [addIssueOpen, setAddIssueOpen] = useState(false);
  const [addIssueQuery, setAddIssueQuery] = useState("");
  const [addIssueResults, setAddIssueResults] = useState<
    LinearIssueSummary[]
  >([]);
  const [addIssueHasSearched, setAddIssueHasSearched] = useState(false);
  const [addIssueSearching, setAddIssueSearching] = useState(false);
  const [addingIssueId, setAddingIssueId] = useState<string | null>(null);
  const [finalEstimate, setFinalEstimate] = useState<{
    roundId: string;
    value: number;
  } | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<
    | { type: "delete-session" }
    | {
        type: "remove-issue";
        item: SessionSnapshot["queue"][number];
      }
    | null
  >(null);
  const [onlineIds, setOnlineIds] = useState<Set<string>>(() =>
    new Set(
      initialSnapshot.participants
        .filter((person) => person.online)
        .map((person) => person.id),
    ),
  );
  useEffect(() => {
    if (!browsingId || demoMode) return;
    const controller = new AbortController();
    fetch(`/api/sessions/${initialSnapshot.id}/preview?itemId=${encodeURIComponent(browsingId)}`, { signal: controller.signal })
      .then(async response => { const data = await response.json(); checkRoomAccess(response, data); if (!response.ok) throw new Error(data.error ?? "Could not refresh preview"); if (!controller.signal.aborted) setPreviewItem(data.item); })
      .catch(error => { if (!controller.signal.aborted) setPreviewNotice(`${error.message}. Showing the saved ticket preview.`); });
    return () => controller.abort();
  }, [browsingId, checkRoomAccess, demoMode, initialSnapshot.id]);

  useEffect(() => {
    if (!previewNotice) return;
    const timeout = window.setTimeout(() => setPreviewNotice(null), 4000);
    return () => window.clearTimeout(timeout);
  }, [previewNotice]);

  useEffect(() => {
    if (!openMenu) return;
    const close = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".room-popover-anchor") || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      setOpenMenu(null);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [openMenu]);

  const refreshInFlight = useRef<Promise<boolean> | null>(null);
  const addIssueDialogRef = useRef<HTMLElement>(null);
  const addIssueReturnFocusRef = useRef<HTMLElement | null>(null);
  const addIssueBusyRef = useRef(false);

  useEffect(() => {
    addIssueBusyRef.current = Boolean(addingIssueId) || addIssueSearching;
  }, [addIssueSearching, addingIssueId]);

  const refresh = useCallback(async (): Promise<boolean> => {
    if (demoMode) return true;
    if (refreshInFlight.current) return refreshInFlight.current;

    const request = (async () => {
      try {
        const { data, response } = await requestRoomJson<RoomApiResponse>(
          `/api/sessions/${initialSnapshot.id}/snapshot`,
          { cache: "no-store" },
          8_000,
        );
        if (response.status === 503 && data.code === LINEAR_ACCESS_UNAVAILABLE) {
          setSyncState("access-unavailable");
          return false;
        }
        if (!response.ok || !data.snapshot) {
          throw new Error(data.error ?? "Could not refresh the session");
        }
        setSnapshot(data.snapshot);
        setSyncState("connected");
        return true;
      } catch {
        setSyncState(navigator.onLine ? "reconnecting" : "offline");
        return false;
      } finally {
        refreshInFlight.current = null;
      }
    })();
    refreshInFlight.current = request;
    return request;
  }, [demoMode, initialSnapshot.id, requestRoomJson]);

  useEffect(() => {
    if (demoMode) return;
    const timer = window.setInterval(() => {
      // Keep the fallback for active viewers, without polling an idle/offline tab.
      // Visibility/online events below refresh immediately when the user returns.
      if (document.visibilityState === "visible" && navigator.onLine) void refresh();
    }, 5_000);
    const recover = () => {
      setSyncState(navigator.onLine ? "reconnecting" : "offline");
      if (navigator.onLine) void refresh();
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("online", recover);
    window.addEventListener("offline", recover);
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);

    const key = process.env.NEXT_PUBLIC_PUSHER_KEY;
    const cluster = process.env.NEXT_PUBLIC_PUSHER_CLUSTER;
    let pusher: Pusher | null = null;

    let cancelled = false;
    if (key && cluster) {
      void import("pusher-js").then(({ default: PusherClient }) => {
        if (cancelled) return;
        pusher = new PusherClient(key, {
          cluster,
          channelAuthorization: {
            endpoint: "/api/pusher/auth",
            transport: "ajax",
          },
        });
        pusher.connection.bind("connected", () => void refresh());
        const channel = pusher.subscribe(
          `presence-session-${initialSnapshot.id}`,
        );
        channel.bind("session-changed", () => void refresh());
        channel.bind("pusher:subscription_succeeded", (members: {
          each: (callback: (member: { id: string }) => void) => void;
        }) => {
          const next = new Set<string>();
          members.each((member) => next.add(member.id));
          setOnlineIds(next);
        });
        channel.bind(
          "pusher:member_added",
          (member: { id: string }) =>
            setOnlineIds((current) => new Set(current).add(member.id)),
        );
        channel.bind(
          "pusher:member_removed",
          (member: { id: string }) =>
            setOnlineIds((current) => {
              const next = new Set(current);
              next.delete(member.id);
              return next;
            }),
        );
      });
    }

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("online", recover);
      window.removeEventListener("offline", recover);
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      pusher?.unsubscribe(`presence-session-${initialSnapshot.id}`);
      pusher?.disconnect();
    };
  }, [demoMode, initialSnapshot.id, refresh]);

  useEffect(() => {
    if (!addIssueOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !addIssueBusyRef.current) {
        setAddIssueOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = addIssueDialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      addIssueReturnFocusRef.current?.focus();
    };
  }, [addIssueOpen]);

  const activeItem = snapshot.queue.find(
    (item) => item.id === snapshot.activeItemId,
  );
  const viewedItem = (browsingId && previewItem?.id === browsingId ? previewItem : snapshot.queue.find(item => item.id === browsingId)) ?? activeItem;
  const issuePaneRef = useRef<HTMLElement>(null);
  const viewedItemId = viewedItem?.id;
  const previousViewedItemId = useRef(viewedItemId);
  useEffect(() => {
    if (previousViewedItemId.current === viewedItemId) return;
    previousViewedItemId.current = viewedItemId;
    // A new ticket must start at its title, including when the facilitator
    // advances from controls below the ticket on a scrolling phone layout.
    const pane = issuePaneRef.current;
    pane?.scrollTo({ top: 0, behavior: "instant" });
    if (pane && pane.getBoundingClientRect().top < 0) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [viewedItemId]);
  const browsing = Boolean(viewedItem && viewedItem.id !== activeItem?.id);
  const me = snapshot.participants.find(
    (person) => person.id === snapshot.currentUserId,
  );
  const isFacilitator = snapshot.currentUserRole === "facilitator";
  const isEligibleVoter =
    Boolean(snapshot.round?.eligibleVoterIds.includes(snapshot.currentUserId));
  const canVote = snapshot.round?.status === "voting" && isEligibleVoter && !browsing;
  const revealed =
    snapshot.round?.status === "revealed" ||
    snapshot.round?.status === "finalized";
  const attachedFigmaDesigns =
    viewedItem?.attachments?.filter(
      (attachment) =>
        attachment.sourceType?.toLowerCase() === "figma" ||
        isFigmaUrl(attachment.url),
    ) ?? [];
  const describedFigmaDesigns = extractFigmaUrls(
    viewedItem?.description,
  ).map((url, index) => ({
    id: `description-figma-${index}`,
    title: figmaPreviewTitle(url),
    subtitle: "Linked in description",
    url,
    sourceType: "figma",
  }));
  const figmaAttachments = [
    ...attachedFigmaDesigns,
    ...describedFigmaDesigns,
  ].filter(
    (attachment, index, all) =>
      all.findIndex((candidate) => candidate.url === attachment.url) === index,
  );
  const otherAttachments =
    viewedItem?.attachments?.filter(
      (attachment) =>
        !attachedFigmaDesigns.some((item) => item.id === attachment.id),
    ) ?? [];
  const eligibleParticipants =
    snapshot.round?.eligibleVoterIds
      .map((id) =>
        snapshot.participants.find((participant) => participant.id === id),
      )
      .filter((participant) => participant !== undefined) ?? [];
  const submittedVoteCount = eligibleParticipants.filter(
    (participant) => participant.hasVoted,
  ).length;
  // Revealing an empty round shows nothing. The demo simulates teammates' votes at reveal.
  const canReveal = demoMode || submittedVoteCount > 0;
  const eligibleVoterCount = snapshot.round?.eligibleVoterIds.length ?? 0;
  const revealedVotes = eligibleParticipants
    .map((participant) => participant.vote)
    .filter((vote): vote is number => vote !== null);
  const normalizedAddIssueQuery = addIssueQuery.trim().toLowerCase();
  const addQueuedMatch = normalizedAddIssueQuery
    ? snapshot.queue.find(
        (item) =>
          item.identifier.toLowerCase() === normalizedAddIssueQuery ||
          item.title.toLowerCase().includes(normalizedAddIssueQuery),
      )
    : null;
  const voteSummary = revealed
    ? summarizeVotes(
        revealedVotes,
        snapshot.estimateCards.map((card) => card.value),
      )
    : null;
  const suggestedFinalEstimate = voteSummary?.estimate ?? null;
  const selectedFinalEstimate =
    finalEstimate && finalEstimate.roundId === snapshot.round?.id
      ? finalEstimate.value
      : suggestedFinalEstimate;

  // Votes never disable the cards: the latest choice wins and is sent once the
  // request in flight settles, so the selected card stays visible throughout.
  const voteInFlight = useRef(false);
  const queuedVote = useRef<VoteValue | null>(null);
  async function vote(value: VoteValue) {
    setError(null);
    if (demoMode) {
      setSnapshot((current) =>
        localVote(current, snapshot.currentUserId, value),
      );
      return;
    }
    setSnapshot((current) =>
      optimisticVote(current, current.currentUserId, value),
    );
    if (voteInFlight.current) {
      queuedVote.current = value;
      return;
    }
    voteInFlight.current = true;
    const roundId = snapshot.round?.id;
    let next: VoteValue | null = value;
    try {
      while (next !== null) {
        const sent: VoteValue = next;
        const { data, response } = await requestRoomJson<RoomApiResponse>(
          `/api/sessions/${snapshot.id}/vote`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ value: sent, expectedRoundId: roundId }),
          },
        );
        if (!response.ok || !data.snapshot) {
          throw new Error(data.error ?? "Could not submit your vote");
        }
        next = queuedVote.current !== null && queuedVote.current !== sent ? queuedVote.current : null;
        queuedVote.current = null;
        if (next === null) setSnapshot(data.snapshot);
      }
      setSyncState("connected");
    } catch (caught) {
      queuedVote.current = null;
      setError(
        caught instanceof Error ? caught.message : "Could not submit your vote",
      );
      await refresh();
    } finally {
      voteInFlight.current = false;
    }
  }

  function demoAction(
    action: string,
    payload: Record<string, unknown> = {},
  ) {
    setSnapshot((current) => {
      if (action === "reveal") {
        if (!current.round) return current;
        return {
          ...current,
          round: {
            ...current.round,
            status: "revealed",
            revealedAt: new Date().toISOString(),
          },
          participants: current.participants.map((person, index) =>
            current.round?.eligibleVoterIds.includes(person.id)
              ? {
                  ...person,
                  vote: person.vote ?? ([1, 2, 4, 4][index] as number),
                  hasVoted: true,
                }
              : { ...person, vote: null, hasVoted: false },
          ),
        };
      }
      if (action === "revote") {
        if (!current.round) return current;
        return {
          ...current,
          round: {
            ...current.round,
            number: current.round.number + 1,
            status: "voting",
            revealedAt: null,
          },
          participants: current.participants.map((person) => ({
            ...person,
            vote: null,
            hasVoted: false,
            signal: null,
          })),
        };
      }
      if (action === "activate") {
        const queueItemId = String(payload.queueItemId);
        const round = localRound(current, queueItemId);
        const activatedAt = new Date().toISOString();
        return {
          ...current,
          status: "live",
          endedAt: null,
          activeStartedAt: current.activeStartedAt ?? activatedAt,
          activeItemId: queueItemId,
          queue: current.queue.map((item) => ({
            ...item,
            status:
              item.id === queueItemId
                ? "active"
                : item.status === "active"
                  ? "pending"
                  : item.status,
            activeStartedAt:
              item.id === queueItemId
                ? activatedAt
                : item.status === "active"
                  ? null
                  : item.activeStartedAt,
            elapsedSeconds:
              item.status === "active" && item.id !== queueItemId
                ? accumulatedElapsedSeconds(
                    item.elapsedSeconds,
                    item.activeStartedAt,
                  )
                : item.elapsedSeconds,
            finalEstimate: item.id === queueItemId ? null : item.finalEstimate,
            groomingOutcome: item.id === queueItemId ? null : item.groomingOutcome,
            groomingNote: item.id === queueItemId ? null : item.groomingNote,
            decidedAt: item.id === queueItemId ? null : item.decidedAt,
          })),
          round,
          participants: current.participants.map((person) => ({
            ...person,
            vote: null,
            hasVoted: false,
            signal: null,
          })),
        };
      }
      if (action === "participant-role") {
        const votingEnabled = Boolean(payload.votingEnabled);
        const participantUserId = String(payload.participantUserId);
        const eligibleVoterIds = current.round
          ? votingEnabled
            ? [...new Set([...current.round.eligibleVoterIds, participantUserId])]
            : current.round.eligibleVoterIds.filter(
                (userId) => userId !== participantUserId,
              )
          : [];
        return {
          ...current,
          participants: current.participants.map((person) =>
            person.id === participantUserId
              ? {
                  ...person,
                  role: payload.role as ParticipantRole,
                  votingEnabled,
                  hasVoted: votingEnabled ? person.hasVoted : false,
                  vote: votingEnabled ? person.vote : null,
                }
              : person,
          ),
          round: current.round
            ? { ...current.round, eligibleVoterIds }
            : null,
        };
      }
      if (action === "finalize" || action === "skip") {
        if (!current.activeItemId) return current;
        const saved = action === "finalize";
        const nextId = nextPendingItemId(current.queue, current.activeItemId);
        const decidedAt = new Date().toISOString();
        const sessionElapsed = accumulatedElapsedSeconds(
          current.elapsedSeconds,
          current.activeStartedAt,
        );
        return {
          ...current,
          status: nextId ? "live" : "ended",
          endedAt: nextId ? null : decidedAt,
          activeStartedAt: nextId ? current.activeStartedAt : null,
          elapsedSeconds: nextId ? current.elapsedSeconds : sessionElapsed,
          activeItemId: nextId,
          queue: current.queue.map((item) => {
            if (item.id === nextId) {
              return { ...item, status: "active", activeStartedAt: decidedAt };
            }
            if (item.id !== current.activeItemId) return item;
            return {
              ...item,
              status: saved ? "estimated" : "skipped",
              finalEstimate: saved ? Number(payload.estimate) : item.finalEstimate,
              groomingOutcome: saved ? "ready" : "skipped",
              groomingNote: null,
              decidedAt,
              activeStartedAt: null,
              elapsedSeconds: accumulatedElapsedSeconds(
                item.elapsedSeconds,
                item.activeStartedAt,
              ),
            };
          }),
          round: nextId ? localRound(current, nextId) : null,
          participants: current.participants.map((person) => ({
            ...person,
            vote: null,
            hasVoted: false,
            signal: null,
          })),
        };
      }
      if (action === "finish") {
        const finishedAt = new Date().toISOString();
        return {
          ...current,
          status: "ended",
          endedAt: finishedAt,
          activeStartedAt: null,
          elapsedSeconds: accumulatedElapsedSeconds(
            current.elapsedSeconds,
            current.activeStartedAt,
          ),
          activeItemId: null,
          queue: current.queue.map((item) => ({
            ...item,
            status: item.status === "active" ? "pending" : item.status,
            activeStartedAt: item.status === "active" ? null : item.activeStartedAt,
            elapsedSeconds:
              item.status === "active"
                ? accumulatedElapsedSeconds(
                    item.elapsedSeconds,
                    item.activeStartedAt,
                  )
                : item.elapsedSeconds,
          })),
          round: null,
        };
      }
      return current;
    });
  }

  async function action(
    actionName: string,
    payload: Record<string, unknown> = {},
    overwrite = false,
  ) {
    setError(null);
    if (demoMode) {
      setBrowsingId(null);
      demoAction(actionName, payload);
      if (["activate", "finalize", "skip", "finish"].includes(actionName)) {
        setFinalEstimate(null);
      }
      return;
    }
    // Keep the original round on conflict confirmation, even after a room refresh.
    const commandPayload = { expectedRoundId: snapshot.round?.id ?? null, ...payload };
    setBusy(true);
    try {
      const { data, response } = await requestRoomJson<RoomApiResponse>(
        `/api/sessions/${snapshot.id}/actions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: actionName,
            ...commandPayload,
            ...(overwrite ? { overwrite: true } : {}),
          }),
        },
      );
      if (response.status === 409 && data.code === STALE_ROUND) {
        setConflict(null);
        setFinalEstimate(null);
        await refresh();
        throw new Error(data.error ?? "The voting round changed. Review it before saving again.");
      }
      if (response.status === 409 && !overwrite) {
        setConflict({ action: actionName, payload: commandPayload, message: data.error ?? "This estimate changed in Linear." });
        return;
      }
      if (!response.ok) {
        throw new Error(data.error ?? "Could not update the session");
      }
      setBrowsingId(null);
      if (data.snapshot) {
        if (data.snapshot.activeItemId !== snapshot.activeItemId) {
          setFinalEstimate(null);
        }
        setSnapshot(data.snapshot);
        if (actionName === "finalize") setPreviewNotice(`${activeItem?.identifier ?? "Estimate"} saved to Linear.`);
        setSyncState("connected");
      } else {
        await refresh();
      }
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not update the session",
      );
    } finally {
      setBusy(false);
    }
  }

  async function refreshLinearPreview() {
    if (demoMode) return;
    setRefreshingIssue(true);
    setError(null);
    setPreviewNotice(null);
    try {
      const { data, response } = await requestRoomJson<RoomApiResponse>(
        `/api/sessions/${snapshot.id}/actions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "refresh-issue", expectedRoundId: snapshot.round?.id }),
        },
      );
      if (!response.ok || !data.snapshot) {
        if (data.code === STALE_ROUND) await refresh();
        throw new Error(data.error ?? "Could not refresh from Linear");
      }
      setSnapshot(data.snapshot);
      setSyncState("connected");
      setPreviewNotice("Ticket preview refreshed from Linear.");
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not refresh from Linear",
      );
    } finally {
      setRefreshingIssue(false);
    }
  }

  async function copyInvite() {
    const url = demoMode
      ? `${window.location.origin}/demo`
      : `${window.location.origin}/s/${snapshot.code}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError(`Could not copy automatically. Select and copy this link: ${url}`);
    }
  }

  async function deleteSession() {
    if (demoMode) return;
    setBusy(true);
    setError(null);
    try {
      const { data, response } = await requestRoomJson<{ error?: string }>(
        `/api/sessions/${snapshot.id}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        throw new Error(data.error ?? "Could not delete this session");
      }
      setConfirmTarget(null);
      router.push("/sessions");
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not delete this session",
      );
    } finally {
      setBusy(false);
    }
  }

  async function searchAdditionalIssues(searchQuery = addIssueQuery) {
    setAddIssueHasSearched(true);
    setAddIssueSearching(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        teamId: snapshot.teamId,
        cycleScope: "any",
        ...(snapshot.intake?.cycleId ? { cycleId: snapshot.intake.cycleId } : {}),
        ...(snapshot.intake?.cycleOffset === "backlog" ? { noCycle: "true" } : {}),
        stateTypes: "backlog,unstarted,started,triage",
        estimateScope: "unestimated",
        assigneeScope: "anyone",
        ...(searchQuery.trim() ? { query: searchQuery.trim() } : {}),
      });
      const response = await fetch(`/api/linear/issues?${params}`);
      const data = await response.json();
      checkRoomAccess(response, data);
      if (!response.ok) throw new Error(data.error);
      const queuedIds = new Set(
        snapshot.queue.map((item) => item.linearIssueId),
      );
      setAddIssueResults(
        (data.issues as LinearIssueSummary[]).filter(
          (issue) => !queuedIds.has(issue.id),
        ),
      );
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not load Linear tickets",
      );
    } finally {
      setAddIssueSearching(false);
    }
  }

  function openAddIssue() {
    addIssueReturnFocusRef.current = document.activeElement as HTMLElement | null;
    setAddIssueQuery("");
    setAddIssueResults([]);
    setAddIssueHasSearched(false);
    setAddIssueOpen(true);
  }

  async function addIssue(issue: LinearIssueSummary) {
    setAddingIssueId(issue.id);
    setError(null);
    try {
      const response = await fetch(`/api/sessions/${snapshot.id}/queue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          issueIds: [issue.id],

        }),
      });
      const data = await response.json();
      checkRoomAccess(response, data);
      if (!response.ok) throw new Error(data.error);
      setAddIssueOpen(false);
      await refresh();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not add the ticket",
      );
    } finally {
      setAddingIssueId(null);
    }
  }

  async function removeIssue(item: SessionSnapshot["queue"][number]) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/sessions/${snapshot.id}/queue?itemId=${item.id}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        const data = await response.json();
        checkRoomAccess(response, data);
        throw new Error(data.error);
      }
      await refresh();
      setConfirmTarget(null);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not remove the ticket",
      );
    } finally {
      setBusy(false);
    }
  }

  const handleRoomShortcut = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') ||
      target?.closest("input, textarea, select, [contenteditable='true']")
    ) {
      return;
    }
    if (event.key === "Escape" && shortcutsOpen) {
      setShortcutsOpen(false);
      return;
    }
    if (addIssueOpen) return;
    if (event.key === "?") {
      event.preventDefault();
      setShortcutsOpen((current) => !current);
      return;
    }
    const key = event.key.toLowerCase();
    if (key === "c") {
      event.preventDefault();
      void copyInvite();
      return;
    }
    if (event.key === "Escape" && openMenu) {
      setOpenMenu(null);
      menuTrigger.current?.focus();
      return;
    }
    if (event.key === "Escape" && browsing) {
      setBrowsingId(null);
      return;
    }
    if ((key === "j" || key === "k") && snapshot.queue.length > 0) {
      event.preventDefault();
      const index = snapshot.queue.findIndex((item) => item.id === viewedItem?.id);
      const target = snapshot.queue[Math.min(snapshot.queue.length - 1, Math.max(0, index + (key === "j" ? 1 : -1)))];
      if (target) setBrowsingId(target.id === activeItem?.id ? null : target.id);
      return;
    }
    if (canVote && /^[1-9]$/.test(key)) {
      const card = snapshot.estimateCards[Number(key) - 1];
      if (card) {
        event.preventDefault();
        void vote(card.value);
      }
      return;
    }
    if (isFacilitator && !browsing && key === "r" && !revealed && !busy && eligibleVoterCount > 0 && canReveal) {
      event.preventDefault();
      void action("reveal");
      return;
    }
    if (
      isFacilitator &&
      !browsing &&
      key === "n" &&
      revealed &&
      selectedFinalEstimate !== null &&
      !busy
    ) {
      event.preventDefault();
      void action("finalize", {
        estimate: selectedFinalEstimate,
      });
    }
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleRoomShortcut(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const voterRole = isFacilitator ? "facilitator" : isEligibleVoter ? "voter" : "observer";
  const live = snapshot.status === "live";
  const showDock = Boolean(activeItem) && live;
  const estimated = snapshot.queue.filter((item) => item.status === "estimated").length;
  const activeIndex = snapshot.queue.findIndex((item) => item.id === activeItem?.id);
  const chooseFinal = (value: number) =>
    snapshot.round && setFinalEstimate({ roundId: snapshot.round.id, value });
  const finalLabel = selectedFinalEstimate === null ? "" : voteLabel(selectedFinalEstimate, snapshot.estimateCards);
  const roundStatus = (() => {
    if (!snapshot.round) return "";
    if (browsing) return `Return to ${activeItem?.identifier ?? "the current ticket"} to vote`;
    if (revealed && voteSummary) {
      return voteSummary.unanimous
        ? `Everyone chose ${voteLabel(voteSummary.min, snapshot.estimateCards)}`
        : `Votes from ${voteLabel(voteSummary.min, snapshot.estimateCards)} to ${voteLabel(voteSummary.max, snapshot.estimateCards)}`;
    }
    if (revealed) return "No votes this round";
    if (canVote && !me?.hasVoted) return "Pick an estimate";
    if (canVote) return "Voted · change it until reveal";
    if (eligibleVoterCount > 0 && submittedVoteCount === eligibleVoterCount) return "Everyone has voted";
    return `${submittedVoteCount} of ${eligibleVoterCount} voted`;
  })();
  // A second round is worth naming: it tells everyone this is a re-vote.
  const statusLine = snapshot.round && snapshot.round.number > 1 && !browsing
    ? `Round ${snapshot.round.number} · ${roundStatus}`
    : roundStatus;

  function toggleMenu(menu: "agenda" | "more" | "team", trigger: HTMLButtonElement) {
    menuTrigger.current = trigger;
    setOpenMenu((current) => (current === menu ? null : menu));
  }

  function browseTo(itemId: string) {
    setOpenMenu(null);
    setBrowsingId(itemId === activeItem?.id ? null : itemId);
  }

  const teamPanel = (
    <>
      <div className="dock-team-head">
        <span>Team</span>
        <span className="rail-count">{snapshot.participants.length}</span>
        {isFacilitator && (
          <button aria-pressed={managingRoles} className="room-link" onClick={() => setManagingRoles((current) => !current)} type="button">
            {managingRoles ? "Done" : "Roles"}
          </button>
        )}
      </div>
      <ul className="team-list" data-sensitive>
        {snapshot.participants.map((person) => (
          <Participant
            cards={snapshot.estimateCards}
            editable={isFacilitator && managingRoles}
            key={person.id}
            onRole={(role, votingEnabled) =>
              void action("participant-role", {
                participantUserId: person.id,
                role,
                votingEnabled,
                addToCurrentRound: votingEnabled,
              })
            }
            online={demoMode || onlineIds.has(person.id)}
            person={person}
            revealed={revealed}
          />
        ))}
      </ul>
    </>
  );

  const agendaItems = (
    <ol className="agenda-list">
      {snapshot.queue.map((item, index) => {
        const canRemove = isFacilitator && !demoMode && item.status === "pending";
        const isActive = item.id === snapshot.activeItemId;
        return (
          <li className="agenda-row" key={item.id}>
            <button
              aria-current={item.id === viewedItem?.id ? "true" : undefined}
              className={`agenda-item${isActive ? " is-active" : ""} is-${item.status}`}
              disabled={busy}
              onClick={() => browseTo(item.id)}
              type="button"
            >
              <span className="agenda-mark" aria-hidden="true">
                {item.status === "estimated" ? <CheckCircle2 size={14} /> : item.status === "skipped" ? <SkipForward size={14} /> : isActive ? <CircleDot size={14} /> : String(index + 1)}
              </span>
              <span className="agenda-text">
                <span className="agenda-title">{item.title}</span>
                <span className="agenda-meta">
                  {item.identifier}
                  {isActive && " · Now"}
                  {item.groomingOutcome && item.groomingOutcome !== "ready" ? ` · ${groomingOutcomeLabel(item.groomingOutcome)}` : ""}
                </span>
              </span>
              {item.finalEstimate !== null && (
                <span className="agenda-estimate">{voteLabel(item.finalEstimate, snapshot.estimateCards)}</span>
              )}
            </button>
            {canRemove && (
              <button
                aria-label={`Remove ${item.identifier} from session`}
                className="agenda-remove"
                disabled={busy}
                onClick={() => setConfirmTarget({ type: "remove-issue", item })}
                title="Remove from session"
                type="button"
              >
                <X size={14} />
              </button>
            )}
          </li>
        );
      })}
    </ol>
  );

  return (
    <main className={`room room--${voterRole}${showDock ? " has-dock" : ""}`} data-phase={revealed ? "revealed" : "voting"}>
      <header className="room-bar">
        <Brand compact href={demoMode ? "/" : "/sessions"} />
        <span className="room-name" data-sensitive title={snapshot.title}>{snapshot.title}</span>
        {snapshot.queue.length > 0 && snapshot.status !== "draft" && (
          <div className="room-popover-anchor room-agenda-trigger">
            <button
              aria-expanded={openMenu === "agenda"}
              aria-haspopup="true"
              aria-label="Agenda"
              className="room-chip"
              onClick={(event) => toggleMenu("agenda", event.currentTarget)}
              type="button"
            >
              <span className="mono">{(viewedItem ?? activeItem)?.identifier ?? "Agenda"}</span>
              {activeIndex >= 0 && <span className="room-chip-sub">{activeIndex + 1} of {snapshot.queue.length}</span>}
              <ChevronDown size={14} aria-hidden="true" />
            </button>
            {openMenu === "agenda" && (
              <div className="room-popover room-popover--agenda" role="region" aria-label="Agenda">
                {agendaItems}
              </div>
            )}
          </div>
        )}
        {snapshot.queue.length > 0 && (
          <div className="room-steps" role="img" aria-label={`${estimated} of ${snapshot.queue.length} estimated`}>
            {snapshot.queue.map((item) => (
              <i className={item.status === "estimated" || item.status === "skipped" ? "is-done" : item.id === snapshot.activeItemId ? "is-now" : ""} key={item.id} />
            ))}
          </div>
        )}
        <div className="room-bar-end">
          {demoMode && (
            <nav aria-label="Demo role" className="room-demo-roles">
              <span>Demo</span>
              <Link aria-current={isFacilitator ? "page" : undefined} href="/demo">Facilitator</Link>
              <Link aria-current={!isFacilitator ? "page" : undefined} href="/demo?role=voter">Participant</Link>
            </nav>
          )}
          {snapshot.round && live && (
            <div className="room-popover-anchor">
              <button
                aria-expanded={openMenu === "team"}
                aria-label={`Team · ${snapshot.participants.length} people, ${submittedVoteCount} of ${eligibleVoterCount} voted`}
                className="room-presence"
                onClick={(event) => toggleMenu("team", event.currentTarget)}
                type="button"
              >
                <span className="room-presence-count" aria-hidden="true">{submittedVoteCount}/{eligibleVoterCount}</span>
                <span className="avatars" aria-hidden="true">
                  {eligibleParticipants.slice(0, 6).map((person) => (
                    <Avatar key={person.id} name={person.name} state={person.hasVoted ? "voted" : "waiting"} />
                  ))}
                </span>
              </button>
              {openMenu === "team" && (
                <div className="room-popover room-popover--team" role="region" aria-label="Team">
                  {teamPanel}
                </div>
              )}
            </div>
          )}
          {isFacilitator && snapshot.status !== "ended" && (
            <button aria-label={copied ? "Invite link copied" : "Copy invite link"} className="room-button room-invite" onClick={copyInvite} type="button">
              {copied ? <Check size={15} aria-hidden="true" /> : <Link2 size={15} aria-hidden="true" />}
              <span className="room-button-label" aria-hidden="true">{copied ? "Copied" : "Invite"}</span>
            </button>
          )}
          <div className="room-popover-anchor">
            <button
              aria-expanded={openMenu === "more"}
              aria-haspopup="true"
              aria-label="Session menu"
              className="room-button room-button--icon"
              onClick={(event) => toggleMenu("more", event.currentTarget)}
              type="button"
            >
              <Ellipsis size={17} />
            </button>
            <div className="room-popover room-popover--menu" hidden={openMenu !== "more"} role="region" aria-label="Session menu">
              <p className="menu-title" data-sensitive>{snapshot.title}</p>
              {snapshot.status !== "ended" && (
                <button className="menu-item" onClick={() => { void copyInvite(); setOpenMenu(null); }} type="button">
                  <Link2 size={15} /> {copied ? "Copied" : "Copy invite link"} <kbd>C</kbd>
                </button>
              )}
              {isFacilitator && !demoMode && snapshot.status !== "ended" && (
                <div className="menu-item-host"><SlackInviteButton sessionId={snapshot.id} title={snapshot.title} teamName={snapshot.teamName} issueCount={snapshot.queue.length} code={snapshot.code} /></div>
              )}
              {isFacilitator && live && !demoMode && (
                <button className="menu-item" onClick={() => { setOpenMenu(null); openAddIssue(); }} type="button">
                  <CirclePlus size={15} /> Add ticket
                </button>
              )}
              {activeItem && !demoMode && (
                <button className="menu-item" aria-label="Refresh ticket preview from Linear" disabled={refreshingIssue || browsing} onClick={() => { setOpenMenu(null); void refreshLinearPreview(); }} type="button">
                  <RefreshCw className={refreshingIssue ? "spin" : ""} size={15} /> {refreshingIssue ? "Refreshing…" : "Refresh from Linear"}
                </button>
              )}
              <button className="menu-item" aria-expanded={shortcutsOpen} onClick={() => { setOpenMenu(null); setShortcutsOpen(true); }} type="button">
                <Keyboard size={15} /> Keyboard shortcuts <kbd>?</kbd>
              </button>
              <div className="menu-item-host"><FeedbackButton /></div>
              {isFacilitator && live && (
                <button className="menu-item" disabled={busy} onClick={() => { setOpenMenu(null); void action("finish"); }} type="button">
                  <PauseCircle size={15} /> Finish for now
                </button>
              )}
              {isFacilitator && !demoMode && (
                <>
                  <hr />
                  <button className="menu-item menu-item--danger" disabled={busy} onClick={() => { setOpenMenu(null); setConfirmTarget({ type: "delete-session" }); }} type="button">
                    <Trash2 size={15} /> Delete session
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
        {shortcutsOpen && (
          <section aria-label="Keyboard shortcuts" className="room-popover room-shortcuts" role="dialog">
            <div className="room-shortcuts-head">
              <b>Keyboard shortcuts</b>
              <button aria-label="Close shortcuts" className="room-button room-button--icon" onClick={() => setShortcutsOpen(false)} type="button"><X size={14} /></button>
            </div>
            <dl>
              {isEligibleVoter && <><dt>1–9</dt><dd>Choose an estimate</dd></>}
              {isFacilitator && <><dt>R</dt><dd>Reveal votes</dd><dt>N</dt><dd>Save estimate and go to the next ticket</dd></>}
              <dt>J / K</dt><dd>Read the next or previous ticket</dd>
              <dt>Esc</dt><dd>Back to the current ticket</dd>
              <dt>C</dt><dd>Copy invite link</dd>
              <dt>?</dt><dd>Show or hide shortcuts</dd>
            </dl>
          </section>
        )}
      </header>

      {error && <div className="room-alert" role="alert">{error}</div>}
      {syncState !== "connected" && (
        <div className="room-sync" role="status">
          <LoaderCircle className={syncState === "reconnecting" ? "spin" : ""} size={14} />
          <span>
            {syncState === "offline"
              ? "You’re offline. The session will reconnect automatically."
              : syncState === "access-unavailable"
                ? "Linear access is temporarily unavailable. Showing the last saved room while we retry."
                : "Reconnecting to the session…"}
          </span>
          <button onClick={() => void refresh()} type="button">Retry now</button>
        </div>
      )}
      {previewNotice && (
        <div className="room-toast">
          <Check size={15} aria-hidden="true" />
          <span role="status">{previewNotice}</span>
          <button type="button" aria-label="Dismiss notification" onClick={() => setPreviewNotice(null)}><X size={14} aria-hidden="true" /></button>
        </div>
      )}

      {addIssueOpen && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !addIssueSearching && !addingIssueId) {
              setAddIssueOpen(false);
            }
          }}
        >
          <section aria-labelledby="add-issue-title" aria-modal="true" className="issue-picker-modal" ref={addIssueDialogRef} role="dialog">
            <div className="issue-picker-heading">
              <div>
                <h2 id="add-issue-title">Add a Linear ticket</h2>
                <p>Unpointed tickets will be added to the end of the agenda.</p>
              </div>
              <button aria-label="Close" className="icon-button" disabled={Boolean(addingIssueId)} onClick={() => setAddIssueOpen(false)} type="button">
                <X size={17} />
              </button>
            </div>
            <label htmlFor="linear-ticket-search">Search Linear tickets</label>
            <p id="ticket-search-scope" className="search-scope">{snapshot.teamName} · {snapshot.intake?.cycleOffset === "backlog" ? "No cycle" : snapshot.intake?.cycleId ? snapshot.intake.name : "All cycles"} · Unestimated · Backlog, todo, in progress, and triage · Any assignee. Tickets already in the agenda are hidden. <Link href="/support#missing-tickets" target="_blank">Why tickets may be missing</Link></p>
            <div className="issue-picker-search">
              <Search size={17} />
              <input
                id="linear-ticket-search"
                aria-describedby="ticket-search-scope"
                autoFocus
                onChange={(event) => setAddIssueQuery(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") void searchAdditionalIssues(); }}
                placeholder="Search title or KEY-123…"
                value={addIssueQuery}
              />
              <button disabled={addIssueSearching} onClick={() => void searchAdditionalIssues()} type="button">
                {addIssueSearching ? "Searching…" : addIssueQuery.trim() ? "Search" : "Show recent"}
              </button>
            </div>
            {error && <div className="form-error issue-picker-error">{error}</div>}
            <div className="issue-picker-results">
              {addIssueSearching && addIssueResults.length === 0 ? (
                <div className="issue-picker-empty">
                  <span className="loading-ring" />
                  <b>Searching Linear…</b>
                </div>
              ) : addIssueResults.length === 0 ? (
                <div className="issue-picker-empty">
                  {addQueuedMatch ? <Check size={20} /> : <Search size={20} />}
                  <b>{addQueuedMatch ? "Already in the agenda" : addIssueHasSearched ? "No matching tickets" : "Find one ticket to add"}</b>
                  <p>
                    {addQueuedMatch
                      ? `${addQueuedMatch.identifier} is already part of this session.`
                      : addIssueHasSearched
                        ? "Try another title or ticket ID, or check the filters above. To change the cycle, prepare a new session from Sessions."
                        : "Search by title or ticket ID within the filters above."}
                  </p>
                </div>
              ) : (
                addIssueResults.map((issue) => (
                  <button disabled={Boolean(addingIssueId)} key={issue.id} onClick={() => void addIssue(issue)} type="button">
                    <span>
                      <b>{issue.title}</b>
                      <small>{issue.identifier} · {issue.priorityLabel ?? "No priority"}</small>
                    </span>
                    <em>{addingIssueId === issue.id ? "Adding…" : "Add"}</em>
                  </button>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      <ConfirmDialog
        busy={busy}
        confirmLabel={confirmTarget?.type === "delete-session" ? "Delete session" : "Remove ticket"}
        description={
          confirmTarget?.type === "delete-session"
            ? `Delete “${snapshot.title}” and its vote history?`
            : confirmTarget?.type === "remove-issue"
              ? `Remove ${confirmTarget.item.identifier} from this session?`
              : ""
        }
        detail={
          confirmTarget?.type === "delete-session"
            ? "This cannot be undone. Linear tickets and estimates will not be changed."
            : "The ticket and its estimate will stay unchanged in Linear."
        }
        onCancel={() => setConfirmTarget(null)}
        onConfirm={() => {
          if (confirmTarget?.type === "delete-session") void deleteSession();
          else if (confirmTarget?.type === "remove-issue") void removeIssue(confirmTarget.item);
        }}
        open={confirmTarget !== null}
        title={confirmTarget?.type === "delete-session" ? "Delete this pointing session?" : "Remove this ticket?"}
      />
      <ConfirmDialog open={Boolean(conflict)} variant="primary" title="Estimate changed in Linear" description={conflict?.message ?? ""} detail="Review the change before replacing the existing estimate." confirmLabel="Save my estimate" onCancel={() => setConflict(null)} onConfirm={() => { if (conflict) { const next = conflict; setConflict(null); void action(next.action, next.payload, true); } }} />

      <div className="room-body">
        {isFacilitator && snapshot.queue.length > 0 && snapshot.status !== "draft" && (
          <nav aria-label="Agenda" className="room-rail">
            <div className="rail-head">
              <span>Agenda</span>
              <span className="rail-count">{estimated}/{snapshot.queue.length}</span>
              {live && !demoMode && (
                <button aria-label="Add ticket" className="room-button room-button--icon" onClick={openAddIssue} title="Add ticket" type="button">
                  <CirclePlus size={15} />
                </button>
              )}
            </div>
            {agendaItems}
          </nav>
        )}

        <section className="room-paper" ref={issuePaneRef} aria-label="Ticket">
          {browsing && (
            <div className="browse-bar" role="status">
              <span>Reading {viewedItem?.identifier}. The team is on {activeItem?.identifier ?? "the summary"}.</span>
              <span className="browse-actions">
                {isFacilitator && snapshot.status !== "draft" && (
                  <button className="room-button" type="button" disabled={busy} onClick={() => void action("activate", { queueItemId: viewedItem?.id })}>Move team here</button>
                )}
                <button className="room-button room-button--accent" type="button" disabled={busy} onClick={() => setBrowsingId(null)}>
                  {activeItem ? "Return to current ticket" : "Return to summary"}
                </button>
              </span>
            </div>
          )}
          {viewedItem ? (
            <article className="ticket">
              <div className="ticket-meta" data-sensitive>
                <span className="mono">{viewedItem.identifier}</span>
                {viewedItem.priorityLabel && <span>{viewedItem.priorityLabel}</span>}
                {viewedItem.stateName && <span>{viewedItem.stateName}</span>}
                {viewedItem.projectName && <span>{viewedItem.projectName}</span>}
                {viewedItem.assigneeName && <span>{viewedItem.assigneeName}</span>}
                {viewedItem.labels.map((label) => <span className="ticket-label" key={label}>{label}</span>)}
                {!demoMode && (
                  <a className="ticket-open" href={viewedItem.url} target="_blank" rel="noreferrer">
                    Open in Linear <ExternalLink size={13} />
                  </a>
                )}
              </div>
              <h1 tabIndex={-1}>{viewedItem.title}</h1>
              {figmaAttachments.length > 0 && (
                <section className="ticket-figma">
                  <h3>Figma</h3>
                  {figmaAttachments.map((attachment) => (
                    <div className="ticket-figma-item" key={attachment.id}>
                      <div>
                        <b>{attachment.title}</b>
                        <a href={attachment.url} rel="noreferrer" target="_blank">Open in Figma <ExternalLink size={12} /></a>
                      </div>
                      <iframe allowFullScreen loading="lazy" src={figmaEmbedUrl(attachment.url)} title={attachment.title} />
                    </div>
                  ))}
                </section>
              )}
              {otherAttachments.length > 0 && (
                <section className="ticket-attachments">
                  <h3>Attachments</h3>
                  {otherAttachments.map((attachment) => (
                    <a href={attachment.url} key={attachment.id} rel="noreferrer" target="_blank">{attachment.title} <ExternalLink size={12} /></a>
                  ))}
                </section>
              )}
              <div className="ticket-body" data-sensitive>
                {viewedItem.description ? (
                  <ReactMarkdown
                    components={{
                      a: ({ children, ...props }) => <a {...props} rel="noreferrer" target="_blank">{children}</a>,
                      img: ({ alt, src }) => {
                        const proxied = proxiedLinearMediaUrl(typeof src === "string" ? src : undefined);
                        return proxied ? <img alt={alt ?? ""} loading="lazy" src={proxied} /> : null;
                      },
                    }}
                    rehypePlugins={[rehypeSanitize]}
                    remarkPlugins={[remarkGfm]}
                  >
                    {viewedItem.description}
                  </ReactMarkdown>
                ) : (
                  <p className="ticket-empty">No description yet. Open the ticket in Linear to add context.</p>
                )}
              </div>
              {(viewedItem.subIssues?.length ?? 0) > 0 && (
                <section className="ticket-subissues">
                  <h3>Sub-issues</h3>
                  <ul>
                    {viewedItem.subIssues.map((subIssue) => (
                      <li key={subIssue.id}>
                        <span className="mono">{subIssue.identifier}</span>
                        <span>{subIssue.title}</span>
                        <small>{subIssue.stateName ?? "No status"}</small>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </article>
          ) : snapshot.status === "draft" ? (
            <WaitingRoom
              isFacilitator={isFacilitator}
              participantCount={snapshot.participants.length}
              participants={snapshot.participants}
              prepareHref={`/sessions/${snapshot.id}/prepare`}
              ticketCount={snapshot.queue.length}
              title={snapshot.title}
            />
          ) : (
            <SessionSummary
              busy={busy}
              demoMode={demoMode}
              cards={snapshot.estimateCards}
              isFacilitator={isFacilitator}
              items={snapshot.queue}
              onResume={(queueItemId) => void action("activate", { queueItemId })}
              sessionActiveStartedAt={snapshot.activeStartedAt}
              sessionElapsedSeconds={snapshot.elapsedSeconds}
              title={snapshot.title}
            />
          )}
        </section>

        {showDock && activeItem && (
          <section className="room-dock" aria-label="Voting">
            {isFacilitator && (
              <div className="dock-team">{teamPanel}</div>
            )}

            <div className="dock-inner">
              {revealed && (
                <VoteLine
                  cards={snapshot.estimateCards}
                  onChoose={isFacilitator && !browsing ? chooseFinal : undefined}
                  selected={isFacilitator ? selectedFinalEstimate : null}
                  summary={voteSummary}
                  votes={eligibleParticipants.map((person) => ({ id: person.id, name: person.name, value: person.vote }))}
                />
              )}

              {eligibleVoterCount === 0 && !revealed ? (
                isFacilitator ? (
                  <div className="dock-empty no-voters">
                    <Users size={18} aria-hidden="true" />
                    <div>
                      <b>Waiting for voters</b>
                      <p>Invite the team, or vote yourself.</p>
                      <p>Elapsed time includes waiting while this ticket is open.</p>
                      <span className="dock-timer" title="Time on this ticket">
                        <span className="room-sr">Ticket elapsed </span>
                        <ElapsedTimer activeStartedAt={activeItem.activeStartedAt} baseSeconds={activeItem.elapsedSeconds} compact />
                      </span>
                    </div>
                    <button className="room-button" disabled={busy} type="button" onClick={() => void action("participant-role", { participantUserId: snapshot.currentUserId, role: "facilitator", votingEnabled: true, addToCurrentRound: true })}>Join voting</button>
                    <button className="room-button" onClick={copyInvite} type="button">{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? "Copied" : "Copy invite"}</button>
                  </div>
                ) : (
                  <p className="dock-status">Waiting for voters</p>
                )
              ) : (
                <div className="dock-row">
                  <p className="dock-status" role="status">
                    {statusLine}
                    {isFacilitator && (
                      <span className="dock-timer" title="Time on this ticket">
                        <span className="room-sr">Ticket elapsed </span>
                        <ElapsedTimer activeStartedAt={activeItem.activeStartedAt} baseSeconds={activeItem.elapsedSeconds} compact />
                      </span>
                    )}
                  </p>
                  {isFacilitator && !browsing && (
                    <div className="dock-actions">
                      {revealed && <button className="room-button room-button--quiet" disabled={busy} onClick={() => void action("revote")} type="button">Vote again</button>}
                      <button className="room-button room-button--quiet" disabled={busy} onClick={() => void action("skip")} type="button">Skip</button>
                      {revealed ? (
                        <button
                          className="room-button room-button--primary dock-primary"
                          disabled={selectedFinalEstimate === null || busy}
                          onClick={() => void action("finalize", { estimate: selectedFinalEstimate })}
                          type="button"
                        >
                          {demoMode ? `Save ${finalLabel} & next` : `Save ${finalLabel} to Linear`} <kbd aria-hidden="true">N</kbd>
                        </button>
                      ) : (
                        <button
                          className={`room-button dock-primary${submittedVoteCount === eligibleVoterCount ? " room-button--primary" : ""}`}
                          disabled={busy || !canReveal}
                          onClick={() => void action("reveal")}
                          type="button"
                        >
                          Reveal <kbd aria-hidden="true">R</kbd>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {isEligibleVoter && !revealed && (
                <div className="vote-keys" role="group" aria-label="Your estimate">
                  {snapshot.estimateCards.map((card, index) => (
                    <button
                      aria-label={`${card.label} points${index < 9 ? `, shortcut ${index + 1}` : ""}`}
                      aria-pressed={Boolean(me?.hasVoted && me.vote === card.value)}
                      className="vote-key"
                      disabled={!canVote}
                      key={card.value}
                      onClick={() => void vote(card.value)}
                      type="button"
                    >
                      <span>{card.label}</span>
                      {index < 9 && <kbd aria-hidden="true">{index + 1}</kbd>}
                    </button>
                  ))}
                </div>
              )}
              {!isFacilitator && !isEligibleVoter && !revealed && (
                <p className="dock-empty"><Eye size={16} aria-hidden="true" /> You’re observing this round. You’ll vote from the next round.</p>
              )}
              {demoMode && !isFacilitator && !revealed && (
                <button className="room-link dock-demo" disabled={!me?.hasVoted || browsing} onClick={() => demoAction("reveal", {})} type="button">Show team votes</button>
              )}
              {demoMode && !isFacilitator && revealed && (
                <div className="dock-demo">
                  <p>In a real session, your facilitator saves the agreed estimate. Try it with {suggestedFinalEstimate} points.</p>
                  <button className="room-button room-button--primary" disabled={browsing || suggestedFinalEstimate === null} onClick={() => demoAction("finalize", { estimate: suggestedFinalEstimate })} type="button">Simulate save &amp; next</button>
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}

function Avatar({ name, state }: { name: string; state?: "voted" | "waiting" }) {
  return (
    <span className={`avatar${state ? ` is-${state}` : ""}`} style={{ "--avatar-hue": avatarHue(name) } as React.CSSProperties} title={name}>
      {initials(name)}
    </span>
  );
}

function avatarHue(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return hash;
}

/** Revealed votes on the team's estimate scale: the spread is visible at a glance. */
function VoteLine({
  cards,
  votes,
  summary,
  selected,
  onChoose,
}: {
  cards: SessionSnapshot["estimateCards"];
  votes: { id: string; name: string; value: number | null }[];
  summary: ReturnType<typeof summarizeVotes>;
  selected: number | null;
  onChoose?: (value: number) => void;
}) {
  const position = (value: number) => {
    const index = cards.findIndex((card) => card.value === value);
    return cards.length < 2 ? 50 : 6 + (Math.max(0, index) / (cards.length - 1)) * 88;
  };
  const voted = votes.filter((vote): vote is { id: string; name: string; value: number } => vote.value !== null);
  const columns = cards
    .map((card) => ({ card, people: voted.filter((vote) => vote.value === card.value) }))
    .filter((column) => column.people.length > 0);
  const tallest = Math.max(1, ...columns.map((column) => column.people.length));
  const missing = votes.filter((vote) => vote.value === null);
  const extremes = summary && !summary.unanimous
    ? voted.filter((vote) => vote.value === summary.min || vote.value === summary.max)
    : [];
  const minIndex = summary ? cards.findIndex((card) => card.value === summary.min) : -1;
  const maxIndex = summary ? cards.findIndex((card) => card.value === summary.max) : -1;
  const wide = maxIndex - minIndex >= 2;
  let order = 0;
  return (
    <figure className="vote-line" aria-label="Revealed votes">
      <div className="vote-line-plot" style={{ "--stack": tallest } as React.CSSProperties}>
        {summary && !summary.unanimous && (
          <span className="vote-line-band" style={{ left: `${position(summary.min)}%`, width: `${position(summary.max) - position(summary.min)}%` }} />
        )}
        {columns.map(({ card, people }) => (
          <ul className="vote-line-stack" key={card.value} style={{ left: `${position(card.value)}%` }} aria-label={`${card.label}: ${people.map((person) => person.name).join(", ")}`}>
            {people.map((person) => (
              <li key={person.id} style={{ "--order": order++ } as React.CSSProperties}>
                <Avatar name={person.name} />
              </li>
            ))}
          </ul>
        ))}
        <div className="vote-line-axis" />
        {cards.map((card) => {
          const style = { left: `${position(card.value)}%` };
          return onChoose ? (
            <button
              aria-label={`Choose ${card.label} points`}
              aria-pressed={selected === card.value}
              className={`vote-line-tick${summary?.estimate === card.value ? " is-suggested" : ""}`}
              key={card.value}
              onClick={() => onChoose(card.value)}
              style={style}
              type="button"
            >
              {card.label}
            </button>
          ) : (
            <span className={`vote-line-tick${summary?.estimate === card.value ? " is-suggested" : ""}`} key={card.value} style={style}>{card.label}</span>
          );
        })}
      </div>
      <figcaption className="vote-line-caption">
        {summary ? (
          summary.unanimous ? (
            <><b>Everyone agrees on {voteLabel(summary.min, cards)}</b></>
          ) : (
            <>
              <b>Suggested {voteLabel(summary.estimate, cards)}</b>
              <span>
                {wide && extremes.length > 0
                  ? ` · Hear from ${[...new Set(extremes.map((vote) => vote.name.split(" ")[0]))].slice(0, 3).join(" and ")}`
                  : " · Middle vote"}
              </span>
            </>
          )
        ) : (
          <b>No votes</b>
        )}
        {missing.length > 0 && <span className="vote-line-missing"> · {missing.length} didn’t vote</span>}
      </figcaption>
    </figure>
  );
}

function WaitingRoom({
  isFacilitator,
  participantCount,
  participants,
  prepareHref,
  ticketCount,
  title,
}: {
  isFacilitator: boolean;
  participantCount: number;
  participants: SessionParticipant[];
  prepareHref: string;
  ticketCount: number;
  title: string;
}) {
  return (
    <div className="room-waiting">
      <PointedMark size={28} />
      <h1>{title}</h1>
      <p>
        {participantCount} {participantCount === 1 ? "person is" : "people are"} here · {ticketCount}{" "}
        {ticketCount === 1 ? "ticket" : "tickets"} queued
      </p>
      <div className="avatars" aria-label="Joined participants">
        {participants.map((person) => <Avatar key={person.id} name={person.name} />)}
      </div>
      {isFacilitator ? (
        <Link className="room-button room-button--primary" href={prepareHref}>
          Review agenda and start
        </Link>
      ) : (
        <p>Keep this tab open. The first ticket appears automatically.</p>
      )}
    </div>
  );
}

function Participant({
  person,
  online,
  revealed,
  cards,
  editable,
  onRole,
}: {
  person: SessionParticipant;
  online: boolean;
  revealed: boolean;
  cards: SessionSnapshot["estimateCards"];
  editable: boolean;
  onRole: (role: ParticipantRole, votingEnabled: boolean) => void;
}) {
  const roleLabel = person.role === "facilitator" && person.votingEnabled ? "Facilitator · votes" : person.role === "facilitator" ? "Facilitator" : person.role === "observer" ? "Observer" : "Voter";
  return (
    <li className={`team-member${online ? " is-online" : ""}`}>
      <Avatar name={person.name} />
      <span className="team-member-text">
        <span className="team-member-name">{person.name}</span>
        {editable ? (
          <select
            aria-label={`Role for ${person.name}`}
            onChange={(event) => {
              const value = event.target.value;
              if (value === "facilitator-voter") onRole("facilitator", true);
              else {
                const role = value as ParticipantRole;
                onRole(role, role === "voter");
              }
            }}
            value={person.role === "facilitator" && person.votingEnabled ? "facilitator-voter" : person.role}
          >
            <option value="facilitator">Facilitator</option>
            <option value="facilitator-voter">Facilitator + voter</option>
            <option value="voter">Voter</option>
            <option value="observer">Observer</option>
          </select>
        ) : (
          <small>{roleLabel}</small>
        )}
      </span>
      <span
        role="img"
        aria-label={revealed && person.vote !== null ? `${person.name}: ${voteLabel(person.vote, cards)} points` : person.hasVoted ? `${person.name}: voted` : !person.votingEnabled ? `${person.name}: not voting` : `${person.name}: waiting for vote`}
        className={`vote-chip${person.hasVoted ? " is-voted" : ""}${revealed ? " is-revealed" : ""}${!person.votingEnabled ? " is-off" : ""}`}
      >
        {revealed && person.vote !== null ? voteLabel(person.vote, cards) : person.hasVoted ? <Check size={13} /> : !person.votingEnabled ? <Eye size={13} /> : null}
      </span>
    </li>
  );
}
