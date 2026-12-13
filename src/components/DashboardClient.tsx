"use client";

import {
  ArrowRight,
  ChevronDown,
  Settings,
  LogOut,
  Plus,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";

import { FeedbackButton } from "@/components/FeedbackButton";
import { Brand } from "@/components/Brand";
import type {
  LinearTeamSummary,
  SessionStatus,
} from "@/lib/domain";


interface SessionListItem {
  id: string;
  code: string;
  title: string;
  teamName: string;
  teamId: string;
  hosted: boolean;
  status: SessionStatus;
  updatedAt: string;
  activeQueueItemId: string | null;
  issueCount: number;
}

interface DashboardClientProps {
  user: { name: string; avatarUrl: string | null };
  teams: LinearTeamSummary[];
  initialSessions: SessionListItem[];
}

function initials(name: string) {
  return name
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function suggestedSessionTitle() {
  const date = new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
  }).format(new Date());
  return `Pointing · ${date}`;
}

const subscribeToTimeZone = () => () => {};
const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const serverTimeZone = () => "UTC";

export function DashboardClient({
  user,
  teams,
  initialSessions,
}: DashboardClientProps) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const last = initialSessions.find(session => session.hosted && teams.some(team => team.id === session.teamId));
  const preferred = teams.find(team => team.id === last?.teamId) ?? (teams.length === 1 ? teams[0] : undefined);
  const open = initialSessions.find(session => session.hosted && session.teamId === preferred?.id && session.status !== "ended");
  const [teamId, setTeamId] = useState(preferred?.id ?? teams[0]?.id ?? "");
  const [draftId, setDraftId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Hydrate in UTC before switching to the browser's local calendar day.
  const timeZone = useSyncExternalStore(subscribeToTimeZone, browserTimeZone, serverTimeZone);

  async function createSession(quick = false) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: quick ? suggestedSessionTitle() : title, teamId: quick ? preferred?.id : teamId }),
      });
      const result = await response.json();
      if (!response.ok) {
        if (result.upgradeUrl) {
          window.location.href = result.upgradeUrl;
          return;
        }
        throw new Error(result.error ?? "Could not create session");
      }
      const { id, defaults } = result.session;
      if (quick) {
        setDraftId(id);
        const agenda = await fetch(`/api/sessions/${id}/intake`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(defaults),
        });
        if (!agenda.ok) throw new Error((await agenda.json()).error ?? "Could not load the agenda.");
      }
      router.push(`/sessions/${id}/prepare`);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not create session",
      );
      setBusy(false);
    }
  }

  return (
    <main className="dashboard-shell">
      <header className="app-header">
        <Brand href="/sessions" />
        <div className="header-user">
          <FeedbackButton compact />
          <span>{initials(user.name)}</span>
          <div>
            <b>{user.name}</b>
            <small>Linear connected</small>
          </div>
          <Link aria-label="Settings" className="header-icon-link" href="/settings">
            <Settings size={16} />
          </Link>
          <form noValidate action="/api/auth/logout" method="post">
            <button aria-label="Sign out" type="submit">
              <LogOut size={16} />
            </button>
          </form>
        </div>
      </header>

      <section className="dashboard-main">
        <h1 className="dash-title">Sessions</h1>
        {!creating && (
          <section className="dash-next" aria-labelledby="dash-next-title">
            <div className="dash-next-text">
              {(open || preferred) && (
                <span className="dash-eyebrow">
                  {open?.status === "live" ? "Live now" : open ? "Draft in progress" : "Next up"}
                </span>
              )}
              <h2 id="dash-next-title">{open ? open.title : preferred ? preferred.name : "Point your next cycle"}</h2>
              <p>
                {open
                  ? `${preferred?.name} · ${open.issueCount} ${open.issueCount === 1 ? "ticket" : "tickets"}`
                  : preferred
                    ? "Loads the team’s unestimated tickets with its saved defaults. You check the agenda before anyone is invited."
                    : "Pick a Linear team and preview its unestimated tickets before inviting anyone."}
              </p>
            </div>
            <div className="session-actions">
              {preferred && (open || (draftId && !busy) ? (
                <Link className="button button-primary" href={open?.status === "live" ? `/sessions/${open.id}` : `/sessions/${open?.id ?? draftId}/prepare`}>
                  {open?.status === "live" ? "Resume session" : "Open draft"} · {preferred.name} <ArrowRight size={16} aria-hidden="true" />
                </Link>
              ) : (
                <button className="button button-primary" disabled={busy} onClick={() => void createSession(true)} type="button">
                  {busy ? "Loading agenda…" : `Prepare session · ${preferred.name}`}
                </button>
              ))}
              <button className={preferred ? "button button-ghost" : "button button-primary"}
                disabled={busy} onClick={() => {
                  setError(null);
                  setTitle(suggestedSessionTitle());
                  setCreating(true);
                }} type="button">
                <Plus size={16} aria-hidden="true" /> New session
              </button>
            </div>
            {error && <p role="alert" className="form-error">{error} {draftId && "Open the draft to retry."}</p>}
          </section>
        )}

        {creating && (
          <form noValidate
            className="new-session-panel"
            onSubmit={(event) => {
              event.preventDefault();
              void createSession();
            }}
          >
            <div className="panel-intro">
              <div>
                <b>New session</b>
                <p>
                  Estimates use your team’s Linear scale.
                </p>
              </div>
            </div>
            <label>
              Session name
              <input
                autoFocus
                onChange={(event) => setTitle(event.target.value)}
                placeholder={suggestedSessionTitle()}
                value={title}
              />
            </label>
            {teams.length > 0 ? (
              <label>
                Linear team
                <div className="select-wrap">
                  <select
                    onChange={(event) => setTeamId(event.target.value)}
                    value={teamId}
                  >
                    {teams.map((team) => (
                      <option key={team.id} value={team.id}>
                        {team.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={16} />
                </div>
              </label>
            ) : (
              <div className="form-error">
                No teams with estimates enabled were found. Turn on estimates
                in a Linear team’s settings, then reconnect.
              </div>
            )}
            {error && <div className="form-error">{error}</div>}
            <div className="panel-actions">
              <button
                className="button button-ghost"
                onClick={() => setCreating(false)}
                type="button"
              >
                Cancel
              </button>
              <button
                className="button button-primary"
                disabled={!title.trim() || !teamId || busy}
                type="submit"
              >
                {busy ? "Creating…" : "Preview agenda"}
                <ArrowRight size={16} />
              </button>
            </div>
          </form>
        )}

        <section className="session-section">
          <div className="section-heading">
            <h2>Recent</h2>
            <span>{initialSessions.length} {initialSessions.length === 1 ? "session" : "sessions"}</span>
          </div>
          {initialSessions.length === 0 && !creating ? (
            <div className="empty-sessions">
              <b>No sessions yet</b>
              <p>Sessions you host or join appear here.</p>
            </div>
          ) : (
            <div className="session-list">
              {initialSessions.map((session) => {
                const destination =
                  session.status === "draft"
                    ? `/sessions/${session.id}/prepare`
                    : `/sessions/${session.id}`;
                return (
                  <Link
                    className="session-row"
                    href={destination}
                    key={session.id}
                  >
                    <span className={`session-status ${session.status}`} aria-hidden="true" />
                    <div className="session-info">
                      <b>{session.title}</b>
                      <span>
                        {session.status === "draft" ? "Draft" : session.status === "live" ? "Live" : "Ended"} · {session.teamName} · {session.issueCount}{" "}
                        {session.issueCount === 1 ? "ticket" : "tickets"}
                      </span>
                    </div>
                    <div className="session-meta">
                      {new Intl.DateTimeFormat("en", {
                        month: "short",
                        day: "numeric",
                        timeZone,
                      }).format(new Date(session.updatedAt))}
                    </div>
                    <span className="session-open">
                      {session.status === "draft" ? "Prepare" : session.status === "ended" ? "View summary" : "Join session"}
                      <ArrowRight size={15} aria-hidden="true" />
                    </span>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      </section>
    </main>
  );
}
