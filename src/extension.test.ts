import type { Permit } from "permitio";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PermitError } from "#src/errors.js";
import type { PermitExtensionConfig } from "#src/extension-config.js";
import { createPermitClientExtension } from "#src/extension.js";
import { logger } from "#src/logger.js";
import type { OperationParams } from "#src/extension.js";
import type { User } from "#src/permission-models.js";
import type { QueryArgs } from "#src/prisma-mapping.js";

const sdk = vi.hoisted(() => ({
  check: vi.fn<(...args: unknown[]) => Promise<boolean>>(),
  bulkCheck: vi.fn<(...args: unknown[]) => Promise<boolean[]>>(),
  getUserPermissions: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  create: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  update: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  remove: vi.fn<(...args: unknown[]) => Promise<void>>(),
}));

vi.mock(import("permitio"), () => ({
  // Only the members PermitClient uses.
  Permit: class {
    check = sdk.check;
    bulkCheck = sdk.bulkCheck;
    getUserPermissions = sdk.getUserPermissions;
    api = {
      tenants: { list: () => Promise.resolve([]) },
      resourceInstances: { create: sdk.create, update: sdk.update, delete: sdk.remove },
    };
  } as unknown as typeof Permit,
}));

/** The parts of the extension definition the tests call. */
interface ExtensionDefinition {
  client: {
    $permit: {
      check(user: User, action: string, resource: string, context?: object): Promise<boolean>;
      enforceCheck(user: User, action: string, resource: string): Promise<void>;
      getAllowedResourceIds(user: string, resourceType: string, action: string): Promise<string[]>;
      getConfig(): PermitExtensionConfig;
      getPermitClient(): unknown;
      client: unknown;
      setUser(user: User): unknown;
      filterQueryResults<T extends { id: unknown }>(
        action: string,
        resourceType: string,
        results: T[],
      ): Promise<T[]>;
    };
  };
  query: { $allModels: { $allOperations(params: OperationParams): Promise<unknown> } };
}

function extension(options: Omit<PermitExtensionConfig, "permitConfig"> = {}, debug = false) {
  const factory = createPermitClientExtension({
    permitConfig: { token: "test-token", pdp: "http://localhost:7766", debug },
    enableAutomaticChecks: true,
    ...options,
  }) as unknown as (client: { $extends(definition: unknown): unknown }) => ExtensionDefinition;
  const definition = factory({ $extends: (value) => value });
  const { $permit } = definition.client;
  const run = async (
    model: string,
    operation: string,
    args: QueryArgs = {},
    result: unknown = [],
  ): Promise<{ result: unknown; query: ReturnType<typeof vi.fn> }> => {
    const query = vi.fn<(args: QueryArgs) => Promise<unknown>>(() => Promise.resolve(result));
    const returned = await definition.query.$allModels.$allOperations({
      model,
      operation,
      args,
      query,
    });
    return { result: returned, query };
  };
  return { $permit, run };
}

describe(createPermitClientExtension, () => {
  beforeEach(() => {
    sdk.check.mockResolvedValue(true);
  });

  describe("automatic checks", () => {
    it("runs the query unchecked when automatic checks are off", async () => {
      const { $permit, run } = extension({ enableAutomaticChecks: false });
      $permit.setUser("u1");
      const { query } = await run("Document", "findMany", { where: { id: "1" } });

      expect(query).toHaveBeenCalledWith({ where: { id: "1" } });
      expect(sdk.check).not.toHaveBeenCalled();
    });

    it("runs the query unchecked when no user is set", async () => {
      const { run } = extension();
      const { query } = await run("Document", "findMany");

      expect(query).toHaveBeenCalledTimes(1);
      expect(sdk.check).not.toHaveBeenCalled();
    });

    it("checks the operation's action on the resource before the query", async () => {
      const { $permit, run } = extension();
      $permit.setUser("u1");
      const { result, query } = await run(
        "BlogPost",
        "findUnique",
        { where: { id: "p1" } },
        { id: "p1" },
      );

      expect(sdk.check).toHaveBeenCalledWith(
        "u1",
        "read",
        { type: "blog_post", key: "p1", attributes: { id: "p1" } },
        undefined,
      );
      expect(query).toHaveBeenCalledWith({ where: { id: "p1" } });
      expect(result).toStrictEqual({ id: "p1" });
    });

    it("uses the resource type mapping", async () => {
      const { $permit, run } = extension({ resourceTypeMapping: { BlogPost: "article" } });
      $permit.setUser("u1");
      await run("BlogPost", "create", { data: { title: "T" } }, {});

      expect(sdk.check).toHaveBeenCalledWith(
        "u1",
        "create",
        { type: "article", attributes: { title: "T" } },
        undefined,
      );
    });

    it("throws a PermitError and skips the query when denied", async () => {
      sdk.check.mockResolvedValueOnce(false);
      const { $permit, run } = extension();
      $permit.setUser({ key: "u1", attributes: { role: "viewer" } });
      const denied = run("Document", "delete", { where: { id: "d1" } });

      await expect(denied).rejects.toThrow(
        new PermitError(
          "Permission denied: User u1 is not allowed to perform delete operation on " +
            "document:d1 resource",
        ),
      );
    });

    it("checks as the last user set", async () => {
      const { $permit, run } = extension();
      $permit.setUser("u1");
      $permit.setUser("u2");
      await run("Document", "findFirst");

      expect(sdk.check).toHaveBeenCalledWith("u2", "read", { type: "document" }, undefined);
    });

    it.each([
      [{ excludedModels: ["AuditLog"] }, "AuditLog", "create"],
      [{ excludedOperations: ["count"] }, "Document", "count"],
    ])("skips the check for %j", async (options, model, operation) => {
      const { $permit, run } = extension(options);
      $permit.setUser("u1");
      const { query } = await run(model, operation);

      expect(query).toHaveBeenCalledTimes(1);
      expect(sdk.check).not.toHaveBeenCalled();
    });
  });

  describe("data filtering", () => {
    it("adds the allowed ids to findMany's where clause", async () => {
      sdk.getUserPermissions.mockResolvedValueOnce({
        "document:1": { permissions: ["document:read"] },
        "document:2": { permissions: ["document:read"] },
      });
      const { $permit, run } = extension({ enableDataFiltering: true });
      $permit.setUser("u1");
      const { query } = await run("Document", "findMany", { where: { archived: false } });

      expect(query).toHaveBeenCalledWith({
        where: { AND: [{ archived: false }, { id: { in: ["1", "2"] } }] },
      });
      expect(sdk.check).not.toHaveBeenCalled();
    });

    it("filters a findMany that has no where clause", async () => {
      sdk.getUserPermissions.mockResolvedValueOnce({
        "document:1": { permissions: ["document:read"] },
      });
      const { $permit, run } = extension({ enableDataFiltering: true });
      $permit.setUser("u1");
      const { query } = await run("Document", "findMany");

      expect(query).toHaveBeenCalledWith({ where: { id: { in: ["1"] } } });
    });

    it("returns no rows without querying when nothing is allowed", async () => {
      sdk.getUserPermissions.mockResolvedValueOnce({});
      const { $permit, run } = extension({ enableDataFiltering: true });
      $permit.setUser("u1");
      const { result, query } = await run("Document", "findMany", {}, [{ id: "1" }]);

      expect(result).toStrictEqual([]);
      expect(query).not.toHaveBeenCalled();
    });

    it("fails the query when the permission lookup fails", async () => {
      sdk.getUserPermissions.mockRejectedValueOnce(new Error("PDP down"));
      const { $permit, run } = extension({ enableDataFiltering: true });
      $permit.setUser("u1");

      await expect(run("Document", "findMany")).rejects.toThrow("PDP down");
    });
  });

  describe("resource sync", () => {
    it("creates the instance in the default tenant after a create", async () => {
      const { $permit, run } = extension({ enableResourceSync: true });
      $permit.setUser("u1");
      await run("Document", "create", { data: { title: "T" } }, { id: "d1", title: "T" });

      expect(sdk.check.mock.lastCall).toStrictEqual([
        "u1",
        "create",
        { type: "document", key: "d1" },
        undefined,
      ]);
      expect(sdk.create).toHaveBeenCalledWith({
        resource: "document",
        key: "d1",
        tenant: "default",
        attributes: {},
      });
    });

    it("syncs the record's attributes field to the configured tenant", async () => {
      const { $permit, run } = extension({ enableAttributeSync: true, defaultTenant: "t1" });
      $permit.setUser("u1");
      await run("Document", "create", {}, { id: "d1", attributes: { level: 2 } });

      expect(sdk.create).toHaveBeenCalledWith({
        resource: "document",
        key: "d1",
        tenant: "t1",
        attributes: { level: 2 },
      });
    });

    it("updates the instance after an update", async () => {
      const { $permit, run } = extension({ enableResourceSync: true });
      $permit.setUser("u1");
      await run("Document", "update", { where: { id: "d1" } }, { id: "d1" });

      expect(sdk.update).toHaveBeenCalledWith("document:d1", { attributes: {} });
    });

    it("deletes the instance after a delete", async () => {
      const { $permit, run } = extension({ enableResourceSync: true });
      $permit.setUser("u1");
      await run("Document", "delete", { where: { id: "d1" } }, { id: "d1" });

      expect(sdk.remove).toHaveBeenCalledWith("document:d1");
    });

    it("does not sync when the instance check denies", async () => {
      sdk.check.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      const { $permit, run } = extension({ enableResourceSync: true });
      $permit.setUser("u1");

      await expect(run("Document", "create", {}, { id: "d1" })).rejects.toThrow(
        "ReBAC Permission denied: User u1 is not allowed to perform create operation on " +
          "document:d1 resource",
      );
      expect(sdk.create).not.toHaveBeenCalled();
    });

    it("syncs nothing for a result without an id or another operation", async () => {
      const { $permit, run } = extension({ enableResourceSync: true });
      $permit.setUser("u1");
      await run("Document", "create", {}, { title: "no id" });
      await run("Document", "upsert", {}, { id: "d1" });

      expect(sdk.create).not.toHaveBeenCalled();
      expect(sdk.update).not.toHaveBeenCalled();
    });
  });

  describe("filterQueryResults", () => {
    it("throws when no user is set", async () => {
      const { $permit } = extension();

      await expect($permit.filterQueryResults("read", "document", [{ id: 1 }])).rejects.toThrow(
        new PermitError("No user set for permission filtering"),
      );
    });

    it("returns the records the user may read", async () => {
      sdk.bulkCheck.mockResolvedValueOnce([false, true]);
      const { $permit } = extension();
      $permit.setUser("u1");
      const records = [
        { id: 1, title: "a" },
        { id: 2, title: "b" },
      ];

      await expect($permit.filterQueryResults("read", "document", records)).resolves.toStrictEqual([
        records[1],
      ]);
    });
  });

  describe("the $permit client methods", () => {
    it("delegate checks to the Permit client", async () => {
      const { $permit } = extension();

      await expect($permit.check("u1", "read", "document", { ip: "1" })).resolves.toBe(true);
      expect(sdk.check).toHaveBeenCalledWith("u1", "read", "document", { ip: "1" });

      sdk.check.mockResolvedValueOnce(false);

      await expect($permit.enforceCheck("u1", "read", "document")).rejects.toThrow(PermitError);
    });

    it("list the allowed resource ids", async () => {
      sdk.getUserPermissions.mockResolvedValueOnce({
        "document:9": { permissions: ["document:read"] },
      });
      const { $permit } = extension();

      await expect($permit.getAllowedResourceIds("u1", "document", "read")).resolves.toStrictEqual([
        "9",
      ]);
    });

    it("return the configuration and the Permit client", () => {
      const { $permit } = extension({ defaultTenant: "t1" });

      expect($permit.getConfig()).toMatchObject({ defaultTenant: "t1" });
      expect($permit.getPermitClient()).toBe($permit.client);
    });

    it("return the user context from setUser", () => {
      const { $permit } = extension();

      expect($permit.setUser("u1")).toStrictEqual({ $permitContext: { user: "u1" } });
    });
  });

  describe("debug logging", () => {
    it("logs each step with debug on, and nothing with it off", async () => {
      const info = vi.spyOn(logger, "info").mockReturnValue(logger);
      const quiet = extension({ enableResourceSync: true });
      quiet.$permit.setUser("u1");
      await quiet.run("Document", "create", {}, { id: "d1" });

      expect(info).not.toHaveBeenCalled();

      const verbose = extension({ enableResourceSync: true, excludedModels: ["Log"] }, true);
      await verbose.run("Document", "findMany");
      verbose.$permit.setUser("u1");
      await verbose.run("Log", "findMany");
      await verbose.run("Document", "create", {}, { id: "d1" });
      const messages = info.mock.calls.map(([message]) => String(message));

      expect(messages).toStrictEqual(
        expect.arrayContaining([
          "[Permit] No user provided, skipping permission check",
          "[Permit] Skipping excluded model/operation: Log/findMany",
          expect.stringContaining("[Permit] Checking ReBAC mutation permission: u1 -> create"),
        ]),
      );
    });
  });
});
