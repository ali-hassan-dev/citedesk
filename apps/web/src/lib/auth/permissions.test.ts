import { describe, expect, it } from "vitest";
import {
  assignableRoles,
  canChangeRole,
  canDeleteWorkspace,
  canInvite,
  canRemoveMember,
  canRenameWorkspace,
} from "./permissions";

describe("workspace settings", () => {
  it("lets owners and admins rename, and only owners delete", () => {
    expect(canRenameWorkspace("owner")).toBe(true);
    expect(canRenameWorkspace("admin")).toBe(true);
    expect(canRenameWorkspace("agent")).toBe(false);

    expect(canDeleteWorkspace("owner")).toBe(true);
    expect(canDeleteWorkspace("admin")).toBe(false);
    expect(canDeleteWorkspace("agent")).toBe(false);
  });

  it("lets owners and admins invite, not agents", () => {
    expect(canInvite("owner")).toBe(true);
    expect(canInvite("admin")).toBe(true);
    expect(canInvite("agent")).toBe(false);
  });
});

describe("changing roles", () => {
  it("lets an owner set any role on anyone", () => {
    expect(assignableRoles("owner", "owner")).toEqual(["owner", "admin", "agent"]);
    expect(assignableRoles("owner", "agent")).toEqual(["owner", "admin", "agent"]);
  });

  it("lets an admin move non-owners between admin and agent only", () => {
    expect(assignableRoles("admin", "agent")).toEqual(["admin", "agent"]);
    expect(canChangeRole("admin", "agent", "owner")).toBe(false);
  });

  it("stops an admin from touching an owner", () => {
    expect(assignableRoles("admin", "owner")).toEqual([]);
  });

  it("stops an agent from changing any role", () => {
    expect(assignableRoles("agent", "agent")).toEqual([]);
    expect(assignableRoles("agent", "admin")).toEqual([]);
  });
});

describe("removing members", () => {
  it("lets anyone leave", () => {
    expect(canRemoveMember("agent", "agent", true)).toBe(true);
    expect(canRemoveMember("owner", "owner", true)).toBe(true);
  });

  it("lets owners remove anyone and admins remove non-owners", () => {
    expect(canRemoveMember("owner", "owner", false)).toBe(true);
    expect(canRemoveMember("admin", "agent", false)).toBe(true);
    expect(canRemoveMember("admin", "admin", false)).toBe(true);
    expect(canRemoveMember("admin", "owner", false)).toBe(false);
  });

  it("stops agents from removing others", () => {
    expect(canRemoveMember("agent", "agent", false)).toBe(false);
  });
});
