/**
 * One definition of an "active" incident, shared by every page that counts them.
 * An incident stops being active once it is Resolved or Closed; every stage before that
 * (New, Triaged, Investigating, Containment pending, Contained, Remediating, Monitoring)
 * still needs someone's attention. Pages that kept their own list of "open" statuses
 * dropped incidents from their counts as soon as they moved past Investigating.
 */
export const INACTIVE_CASE_STATUSES: readonly string[] = ["RESOLVED", "CLOSED"];

export function isActiveCaseStatus(status: string | null | undefined): boolean {
  return !INACTIVE_CASE_STATUSES.includes(String(status ?? "").toUpperCase());
}
