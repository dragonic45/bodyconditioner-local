// Transport-free decision policy: a failed/stale authority reply never keeps a PC actor unlocked.
export function evaluateDesktopSuiteStatus(status, actor, now = Date.now()) {
  if (!actor?.id) return { locked: true, reason: "no_actor" };
  if (status?.authenticated !== true || status.state !== "active"
      || status.actor?.staffId !== actor.id || status.actor?.role !== actor.role
      || status.actor?.storeId !== actor.storeId || status.actor?.employmentState !== "active") {
    return { locked: true, reason: "session_changed" };
  }
  const deadline = Date.parse(status.idleDeadline);
  if (!Number.isFinite(deadline) || deadline <= now) return { locked: true, reason: "idle" };
  return { locked: false, deadline };
}
