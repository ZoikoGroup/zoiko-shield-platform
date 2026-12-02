import { describe, expect, it } from "vitest";
import { isActiveCaseStatus } from "@/lib/incident-status";

describe("isActiveCaseStatus", () => {
  it("counts every stage before Resolved as active, so no page drops an incident mid-response", () => {
    for (const s of ["NEW", "TRIAGED", "INVESTIGATING", "CONTAINMENT_PENDING", "CONTAINED", "REMEDIATING", "MONITORING", "OPEN"]) {
      expect(isActiveCaseStatus(s)).toBe(true);
    }
  });

  it("treats Resolved and Closed as finished, whatever the casing", () => {
    for (const s of ["RESOLVED", "CLOSED", "closed", "Resolved"]) expect(isActiveCaseStatus(s)).toBe(false);
  });
});
