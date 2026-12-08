import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canChangeStaffRole, canChangeStaffRoleTo, canCreateResetLinkFor, canTouchCeoRole } from "@/lib/roles";
import type { Role } from "@/types";

// Mirrors trigger profiles_role_change_ceo_only (0100_role_change_ceo_only.sql).
describe("canChangeStaffRole", () => {
  const ME = "me";
  const OTHER = "other";

  it("lets the CEO change someone else's role", () => {
    assert.equal(canChangeStaffRole("ceo", ME, OTHER), true);
  });

  it("never lets anyone change their own role, CEO included", () => {
    assert.equal(canChangeStaffRole("ceo", ME, ME), false);
    assert.equal(canChangeStaffRole("coo", ME, ME), false);
    assert.equal(canChangeStaffRole("technical", ME, ME), false);
  });

  it("blocks every non-CEO manager from changing anyone's role", () => {
    const nonCeo: Role[] = ["coo", "training_director", "hr", "technical", "teacher", "student_affairs"];
    for (const role of nonCeo) {
      assert.equal(canChangeStaffRole(role, ME, OTHER), false, role);
    }
  });
});

// Mirrors branch role_change_real_ceo_only of the 0100 trigger.
describe("canChangeStaffRoleTo (role ceo needs a real CEO)", () => {
  const realCeo = { role: "ceo" as Role, id: "ceo", hasCeoGrant: false };
  const grantee = { role: "ceo" as Role, id: "coo", hasCeoGrant: true };

  it("lets a real CEO assign and remove the ceo role on others", () => {
    assert.equal(canTouchCeoRole("ceo", false), true);
    assert.equal(canChangeStaffRoleTo(realCeo, "alt", "teacher", "ceo"), true);
    assert.equal(canChangeStaffRoleTo(realCeo, "ceo2", "ceo", "teacher"), true);
  });

  it("lets a CEO-grant holder change non-ceo roles of others", () => {
    assert.equal(canChangeStaffRoleTo(grantee, "gv1", "teacher", "student_affairs"), true);
  });

  it("blocks a CEO-grant holder from giving ceo to a second account", () => {
    assert.equal(canTouchCeoRole("ceo", true), false);
    assert.equal(canChangeStaffRoleTo(grantee, "alt", "teacher", "ceo"), false);
  });

  it("blocks a CEO-grant holder from demoting the real CEO", () => {
    assert.equal(canChangeStaffRoleTo(grantee, "ceo", "ceo", "teacher"), false);
  });

  it("still blocks self change and non-CEO actors", () => {
    assert.equal(canChangeStaffRoleTo(realCeo, "ceo", "ceo", "teacher"), false);
    assert.equal(canChangeStaffRoleTo({ role: "coo", id: "x", hasCeoGrant: false }, "gv", "teacher", "hr"), false);
  });
});

describe("canCreateResetLinkFor", () => {
  it("never lets a CEO-grant holder create a link for a CEO account", () => {
    assert.equal(canCreateResetLinkFor("ceo", "ceo", true), false);
    assert.equal(canCreateResetLinkFor("ceo", "teacher", true), true);
  });

  it("only the CEO creates a reset link for a CEO account", () => {
    assert.equal(canCreateResetLinkFor("ceo", "ceo"), true);
    assert.equal(canCreateResetLinkFor("technical", "ceo"), false);
    assert.equal(canCreateResetLinkFor("coo", "ceo"), false);
  });

  it("keeps CEO/technical able to create links for non-CEO accounts", () => {
    assert.equal(canCreateResetLinkFor("ceo", "technical"), true);
    assert.equal(canCreateResetLinkFor("technical", "teacher"), true);
    assert.equal(canCreateResetLinkFor("technical", "technical"), true);
  });

  it("never lets other roles create links", () => {
    assert.equal(canCreateResetLinkFor("coo", "teacher"), false);
    assert.equal(canCreateResetLinkFor("training_director", "teacher"), false);
  });
});
