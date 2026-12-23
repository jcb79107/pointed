import type { LinearIssueSummary, QueueItemStatus, SessionStatus } from "@/lib/domain";

export function canAddQueueItems(status: SessionStatus): boolean {
  return status === "draft" || status === "live";
}

export function canClearQueue(status: SessionStatus): boolean {
  return status === "draft";
}

export function queueItemRemovalError(
  sessionStatus: SessionStatus,
  itemStatus: QueueItemStatus,
): string | null {
  if (sessionStatus === "ended") return "Ended sessions cannot be changed";
  if (sessionStatus === "live" && itemStatus === "active") {
    return "The active ticket cannot be removed";
  }
  if (
    sessionStatus === "live" &&
    (itemStatus === "estimated" || itemStatus === "skipped")
  ) {
    return "Discussed tickets stay in the session history";
  }
  return null;
}

export function linearIssueFields(issue: LinearIssueSummary) {
  return {
    title: issue.title,
    description: issue.description,
    priorityLabel: issue.priorityLabel,
    priority: issue.priority,
    linearSortOrder: issue.sortOrder,
    stateName: issue.stateName,
    assigneeName: issue.assigneeName,
    projectName: issue.projectName,
    labels: issue.labels,
    subIssues: issue.subIssues,
    attachments: issue.attachments,
    currentEstimate: issue.estimate,
    linearCreatedAt: new Date(issue.createdAt),
    linearUpdatedAt: new Date(issue.updatedAt),
    dueDate: issue.dueDate,
  };
}
