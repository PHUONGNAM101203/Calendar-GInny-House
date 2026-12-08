import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canChangeStaffRole } from "@/lib/roles";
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
