import { ALL_PERMISSIONS, ROLES } from "@tobacco/shared";
import type { StaffPrincipal } from "../../../common/principal";
import { SNAPSHOT_AUDIENCE, inSnapshotAudience, type SnapshotAudience } from "./snapshot-audience";

const principal = (...permissions: string[]) => ({ permissions: new Set(permissions) }) as unknown as StaffPrincipal;
const roleAudiences = (roleId: string): SnapshotAudience[] => {
  const role = ROLES.find((r) => r.id === roleId);
  if (!role) throw new Error(`no role ${roleId}`);
  const p = principal(...role.permissions);
  return (Object.keys(SNAPSHOT_AUDIENCE) as SnapshotAudience[]).filter((a) => inSnapshotAudience(p, a));
};

describe("snapshot audiences (floor snapshots never refuse; they filter)", () => {
  it("only names permissions that exist", () => {
    const known = new Set<string>(ALL_PERMISSIONS);
    for (const [audience, keys] of Object.entries(SNAPSHOT_AUDIENCE)) {
      for (const key of keys) expect({ audience, key, known: known.has(key) }).toEqual({ audience, key, known: true });
    }
  });

  it("gives a user with no permissions nothing", () => {
    for (const audience of Object.keys(SNAPSHOT_AUDIENCE) as SnapshotAudience[]) expect(inSnapshotAudience(principal(), audience)).toBe(false);
  });

  it("keeps the money snapshots away from the receiving floor", () => {
    const clerk = roleAudiences("receiving-clerk");
    expect(clerk).toContain("receiving");
    for (const money of ["payments", "deductions", "dispatch", "approvals", "floorSummary"] as const) expect(clerk).not.toContain(money);
    expect(roleAudiences("ticket-clerk")).not.toContain("payments");
    expect(roleAudiences("ticket-clerk")).not.toContain("deductions");
  });

  it("gives accounts the money chain and the sales it settles", () => {
    expect(roleAudiences("accounts")).toEqual(expect.arrayContaining(["payments", "deductions", "floorSummary", "approvals"]));
  });

  it("gives a dispatch clerk the dispatch snapshot and the floor data it reads", () => {
    const clerk = roleAudiences("dispatch-clerk");
    expect(clerk).toEqual(expect.arrayContaining(["dispatch", "receiving", "floorSummary"]));
    expect(clerk).not.toContain("payments");
  });

  it("gives the TIMB clerk the deductions they import stop orders for, and no payments", () => {
    const clerk = roleAudiences("timb-clerk");
    expect(clerk).toContain("deductions");
    expect(clerk).not.toContain("payments");
    expect(clerk).not.toContain("dispatch");
  });

  it("every shipped working role sees at least one snapshot", () => {
    for (const role of ROLES.filter((r) => !r.isDemoOnly)) expect({ role: role.id, audiences: roleAudiences(role.id).length > 0 }).toEqual({ role: role.id, audiences: true });
  });
});
