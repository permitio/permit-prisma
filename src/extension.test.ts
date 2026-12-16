import type { Permit } from "permitio";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PermitError } from "#src/errors.js";
import type { PermitExtensionConfig } from "#src/extension-config.js";
import type { DataModel } from "#src/field-masking.js";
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
    $forUser(this: unknown, user: User): ExtensionDefinition;
    $permit: {
      check(user: User, action: string, resource: string, context?: object): Promise<boolean>;
      enforceCheck(user: User, action: string, resource: string): Promise<void>;
      getAllowedResourceIds(user: string, resourceType: string, action: string): Promise<string[]>;
      getConfig(): PermitExtensionConfig;
      getPermitClient(): unknown;
      client: unknown;
      withUser<T>(user: User, callback: () => T | PromiseLike<T>): Promise<T>;
      filterQueryResults<T extends { id: unknown }>(
        action: string,
        resourceType: string,
        results: T[],
      ): Promise<T[]>;
    };
  };
  query: { $allModels: { $allOperations(params: OperationParams): Promise<unknown> } };
}

/**
 * A client as the tests drive it: the fake `$extends` returns the definition it is given, so a
 * definition stands for the client it extends.
 */
interface TestClient {
  $permit: ExtensionDefinition["client"]["$permit"];
  run: (
    model: string,
    operation: string,
    args?: QueryArgs,
    result?: unknown,
    query?: (args: QueryArgs) => Promise<unknown>,
  ) => Promise<{ result: unknown; query: (args: QueryArgs) => Promise<unknown> }>;
  /** The `$forUser(user)` client. */
  forUser(user: User): TestClient;
  /** Runs each query inside `withUser(user, ...)`. */
  as(user: User): TestClient["run"];
}

function testClient(definition: ExtensionDefinition): TestClient {
  const { $permit } = definition.client;
  const run: TestClient["run"] = async (
    model,
    operation,
    args = {},
    result = [],
    query = vi.fn<(args: QueryArgs) => Promise<unknown>>(() => Promise.resolve(result)),
  ) => {
    const returned = await definition.query.$allModels.$allOperations({
      model,
      operation,
      args,
      query,
    });
    return { result: returned, query };
  };
  return {
    $permit,
    run,
    forUser: (user) => testClient(definition.client.$forUser.call(definition, user)),
    as:
      (user) =>
      (...args) =>
        $permit.withUser(user, () => run(...args)),
  };
}

function scalarFields(fields: Record<string, string>) {
  return {
    fields: Object.entries(fields).map(([name, type]) => ({ name, kind: "scalar", type })),
  };
}

const blogModel: DataModel = {
  models: {
    Document: scalarFields({ id: "String", title: "String" }),
    BlogPost: scalarFields({ id: "String", title: "String", status: "String" }),
    Transfer: scalarFields({ id: "BigInt", limit: "BigInt", amount: "BigInt" }),
  },
};

function extension(
  options: Omit<PermitExtensionConfig, "permitConfig"> = {},
  debug = false,
  dataModel: DataModel | undefined = blogModel,
): TestClient & { definition: ExtensionDefinition } {
  const factory = createPermitClientExtension({
    permitConfig: { token: "test-token", pdp: "http://localhost:7766", debug },
    enableAutomaticChecks: true,
    ...options,
  }) as unknown as (client: {
    $extends(definition: unknown): unknown;
    _runtimeDataModel?: DataModel | undefined;
  }) => ExtensionDefinition;
  const definition = factory({ $extends: (value) => value, _runtimeDataModel: dataModel });
  return { ...testClient(definition), definition };
}

/** An extension with data filtering on, and a Document model whose `id` has the given type. */
function filtering(idType = "String", options: Omit<PermitExtensionConfig, "permitConfig"> = {}) {
  const models = { Document: scalarFields({ id: idType }), Log: scalarFields({ id: idType }) };
  return extension({ enableDataFiltering: true, ...options }, false, { models });
}

describe(createPermitClientExtension, () => {
  beforeEach(() => {
    sdk.check.mockResolvedValue(true);
  });

  describe("automatic checks", () => {
    it("runs the query unchecked when automatic checks are off", async () => {
      const { as } = extension({ enableAutomaticChecks: false });
      const run = as("u1");
      const { query } = await run("Document", "findMany", { where: { id: "1" } });

      expect(query).toHaveBeenCalledWith({ where: { id: "1" } });
      expect(sdk.check).not.toHaveBeenCalled();
    });

    it("refuses a client without a data model, which tells a field's values from filters", () => {
      const factory = createPermitClientExtension({
        permitConfig: { token: "test-token", pdp: "http://localhost:7766" },
        enableAutomaticChecks: true,
      }) as unknown as (client: object) => unknown;

      expect(() => factory({ $extends: (value: unknown) => value })).toThrow(
        "enableAutomaticChecks and fieldMasking need Prisma's runtime data model",
      );
    });

    it("refuses the query when no user is set", async () => {
      const { run } = extension();
      const query = vi.fn<(args: QueryArgs) => Promise<unknown>>();

      await expect(run("Document", "findMany", {}, [], query)).rejects.toThrow(
        new PermitError(
          "No user set for findMany on Document: query through prisma.$forUser(user) or " +
            "inside prisma.$permit.withUser(user, callback), or exclude the model or operation.",
        ),
      );
      expect(query).not.toHaveBeenCalled();
      expect(sdk.check).not.toHaveBeenCalled();
    });

    it("runs an excluded model's query without a user", async () => {
      const { run } = extension({ excludedModels: ["Log"] });
      const { query } = await run("Log", "findMany");

      expect(query).toHaveBeenCalledTimes(1);
      expect(sdk.check).not.toHaveBeenCalled();
    });

    it("skips data filtering on an excluded model", async () => {
      const { as } = filtering("Int", { excludedModels: ["Log"] });
      const run = as("u1");
      const { query } = await run("Log", "findMany", { where: { level: "info" } }, [{ id: 1 }]);

      expect(query).toHaveBeenCalledWith({ where: { level: "info" } });
      expect(sdk.getUserPermissions).not.toHaveBeenCalled();
    });

    it.each([false, true])(
      "checks a query with BigInt values, then runs it as it was given (debug %s)",
      async (debug) => {
        vi.spyOn(logger, "info").mockReturnValue(logger);
        const run = extension({}, debug).as({ key: "u1", attributes: { accountId: 8n } });
        const args = { where: { id: 7n, limit: 9_007_199_254_740_993n }, data: { amount: 5n } };
        const { query } = await run("Transfer", "update", args);

        const check =
          '[{"key":"u1","attributes":{"accountId":8}},"update",{"type":"transfer","key":"7",' +
          '"attributes":{"id":7,"limit":9007199254740993';

        expect(sdk.check.mock.calls.map((call) => JSON.stringify(call))).toStrictEqual([
          `${check}},"tenant":"default"},null]`,
          `${check},"amount":5},"tenant":"default"},null]`,
        ]);
        expect(query).toHaveBeenCalledExactlyOnceWith({
          where: { id: 7n, limit: 9_007_199_254_740_993n },
          data: { amount: 5n },
        });
      },
    );

    it("checks each withUser callback's queries as its own user, concurrently", async () => {
      const { $permit, run } = extension();
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const first = $permit.withUser("alice", async () => {
        await gate;
        return run("Document", "findMany");
      });
      const second = $permit.withUser("bob", () => run("Document", "findMany"));
      await second;
      release?.();
      await first;
      const users = sdk.check.mock.calls.map(([user]) => user);

      expect(users).toStrictEqual(["bob", "alice"]);
    });

    it("checks the operation's action on the resource before the query", async () => {
      const { as } = extension();
      const run = as("u1");
      const { result, query } = await run(
        "BlogPost",
        "findUnique",
        { where: { id: "p1" } },
        { id: "p1" },
      );

      expect(sdk.check).toHaveBeenCalledWith(
        "u1",
        "read",
        { type: "blog_post", tenant: "default", key: "p1", attributes: { id: "p1" } },
        undefined,
      );
      expect(query).toHaveBeenCalledWith({ where: { id: "p1" } });
      expect(result).toStrictEqual({ id: "p1" });
    });

    it("checks an upsert as an update before and after the write, and as a create", async () => {
      const run = extension().as("u1");
      const args = {
        where: { id: "p1", status: "open" },
        update: { title: "New" },
        create: { id: "p1", title: "First" },
      };
      await run("BlogPost", "upsert", args, {});

      expect(sdk.check.mock.calls).toStrictEqual([
        [
          "u1",
          "update",
          {
            type: "blog_post",
            tenant: "default",
            key: "p1",
            attributes: { id: "p1", status: "open" },
          },
          undefined,
        ],
        [
          "u1",
          "update",
          {
            type: "blog_post",
            tenant: "default",
            key: "p1",
            attributes: { id: "p1", title: "New", status: "open" },
          },
          undefined,
        ],
        [
          "u1",
          "create",
          { type: "blog_post", tenant: "default", attributes: { id: "p1", title: "First" } },
          undefined,
        ],
      ]);
    });

    it("checks in the configured tenant", async () => {
      const run = extension({ defaultTenant: "acme" }).as("u1");
      await run("BlogPost", "upsert", { create: {} });

      const resource = { type: "blog_post", tenant: "acme" };

      expect(sdk.check.mock.calls).toStrictEqual([
        ["u1", "update", resource, undefined],
        ["u1", "create", resource, undefined],
      ]);
    });

    it("uses the resource type mapping", async () => {
      const { as } = extension({ resourceTypeMapping: { BlogPost: "article" } });
      const run = as("u1");
      await run("BlogPost", "create", { data: { title: "T" } }, {});

      expect(sdk.check).toHaveBeenCalledWith(
        "u1",
        "create",
        { type: "article", tenant: "default", attributes: { title: "T" } },
        undefined,
      );
    });

    it("throws a PermitError and skips the query when denied", async () => {
      sdk.check.mockResolvedValueOnce(false);
      const { as } = extension();
      const run = as({ key: "u1", attributes: { role: "viewer" } });
      const denied = run("Document", "delete", { where: { id: "d1" } });

      await expect(denied).rejects.toThrow(
        new PermitError(
          "Permission denied: User u1 is not allowed to perform delete operation on " +
            "document:d1 resource",
        ),
      );
    });

    it("names the values that an update writes when they are what is denied", async () => {
      sdk.check.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      const query = vi.fn<(args: QueryArgs) => Promise<unknown>>();
      const args = { where: { id: "p1" }, data: { status: "published" } };
      const denied = extension().as("u1")("BlogPost", "update", args, undefined, query);

      await expect(denied).rejects.toThrow(
        new PermitError(
          "Permission denied: User u1 is not allowed to perform update operation on " +
            "blog_post:p1 resource with the values it writes",
        ),
      );
      expect(query).not.toHaveBeenCalled();
    });

    it("checks a nested withUser's queries as the inner user", async () => {
      const { $permit, run } = extension();
      await $permit.withUser("outer", async () => {
        await $permit.withUser("inner", () => run("Document", "findFirst"));
        await run("Document", "findFirst");
      });
      const users = sdk.check.mock.calls.map(([user]) => user);

      expect(users).toStrictEqual(["inner", "outer"]);
    });

    it.each([
      [{ excludedModels: ["AuditLog"] }, "AuditLog", "create"],
      [{ excludedOperations: ["count"] }, "Document", "count"],
    ])("skips the check for %j", async (options, model, operation) => {
      const { as } = extension(options);
      const run = as("u1");
      const { query } = await run(model, operation);

      expect(query).toHaveBeenCalledTimes(1);
      expect(sdk.check).not.toHaveBeenCalled();
    });
  });

  describe("$forUser clients", () => {
    it("check every query as their user, with no withUser", async () => {
      const { forUser } = extension();
      await forUser("alice").run("Document", "findFirst");

      expect(sdk.check.mock.calls).toStrictEqual([
        ["alice", "read", { type: "document", tenant: "default" }, undefined],
      ]);
    });

    it("each keep their own user when their queries interleave", async () => {
      const { forUser } = extension();
      const alice = forUser("alice");
      const bob = forUser("bob");
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const first = (async () => {
        await gate;
        return alice.run("Document", "findMany");
      })();
      await bob.run("Document", "findMany");
      release?.();
      await first;
      const users = sdk.check.mock.calls.map(([user]) => user);

      expect(users).toStrictEqual(["bob", "alice"]);
    });

    it("win over an enclosing withUser, inside and outside the client's own withUser", async () => {
      const { $permit, forUser } = extension();
      const alice = forUser("alice");
      await $permit.withUser("outer", async () => {
        await alice.run("Document", "findFirst");
        await alice.$permit.withUser("inner", () => alice.run("Document", "findFirst"));
      });
      const users = sdk.check.mock.calls.map(([user]) => user);

      expect(users).toStrictEqual(["alice", "alice"]);
    });

    it("switch to the user of a $forUser call made on them", async () => {
      const { forUser } = extension();
      await forUser("alice").forUser("bob").run("Document", "findFirst");

      expect(sdk.check.mock.lastCall?.[0]).toBe("bob");
    });

    it("filter query results as their user", async () => {
      sdk.bulkCheck.mockResolvedValueOnce([true]);
      const { forUser } = extension();
      await forUser("alice").$permit.filterQueryResults("read", "document", [{ id: 1 }]);

      expect(sdk.bulkCheck.mock.lastCall?.[0]).toStrictEqual([
        expect.objectContaining({ user: "alice" }),
      ]);
    });

    it("are refused on a client extended after the Permit extension", () => {
      const { definition } = extension();
      const later = { ...definition };

      expect(() => definition.client.$forUser.call(later, "alice")).toThrow(
        new PermitError(
          "$forUser() needs the Permit extension applied last: apply other extensions " +
            "before createPermitClientExtension(), or start the transaction from the " +
            "$forUser() client.",
        ),
      );
    });
  });

  describe("data filtering", () => {
    it("adds the allowed ids to findMany's where clause", async () => {
      sdk.getUserPermissions.mockResolvedValueOnce({
        "document:1": { permissions: ["document:read"] },
        "document:2": { permissions: ["document:read"] },
      });
      const { as } = filtering();
      const run = as("u1");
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
      const { as } = filtering();
      const run = as("u1");
      const { query } = await run("Document", "findMany");

      expect(query).toHaveBeenCalledWith({ where: { id: { in: ["1"] } } });
    });

    it("returns no rows without querying when nothing is allowed", async () => {
      sdk.getUserPermissions.mockResolvedValueOnce({});
      const { as } = filtering();
      const run = as("u1");
      const { result, query } = await run("Document", "findMany", {}, [{ id: "1" }]);

      expect(result).toStrictEqual([]);
      expect(query).not.toHaveBeenCalled();
    });

    it.each([
      ["Int", ["1", "20"], [1, 20]],
      ["Int", ["2147483647", "2147483648", "-2147483648"], [2_147_483_647, -2_147_483_648]],
      ["BigInt", ["1", "9007199254740993"], [1n, 9_007_199_254_740_993n]],
      ["BigInt", ["9223372036854775807", "9223372036854775808"], [9_223_372_036_854_775_807n]],
      ["Int", ["7", "07", "7.0", "7e0", "0x7", "+7", " 7", "-0", "", "seven"], [7]],
      ["BigInt", ["7", "07", "7.0", "7e0", "0x7", "+7", " 7", "-0", "", "seven"], [7n]],
      ["String", ["1", "07", "seven"], ["1", "07", "seven"]],
    ])("filters a model with an %s id, allowed %j, by %s", async (idType, keys, ids) => {
      sdk.getUserPermissions.mockResolvedValueOnce(
        Object.fromEntries(
          keys.map((key) => [`document:${key}`, { permissions: ["document:read"] }]),
        ),
      );
      const run = filtering(idType).as("u1");
      const { query } = await run("Document", "findMany");

      expect(query).toHaveBeenCalledExactlyOnceWith({ where: { id: { in: ids } } });
    });

    it("returns no rows without querying when no allowed key is an id of the model", async () => {
      sdk.getUserPermissions.mockResolvedValueOnce({
        "document:finance": { permissions: ["document:read"] },
        "document:1:draft": { permissions: ["document:read"] },
      });
      const run = filtering("Int").as("u1");
      const { result, query } = await run("Document", "findMany", {}, [{ id: 1 }]);

      expect(result).toStrictEqual([]);
      expect(query).not.toHaveBeenCalled();
    });

    it("fails the query when the permission lookup fails", async () => {
      sdk.getUserPermissions.mockRejectedValueOnce(new Error("PDP down"));
      const { as } = filtering();
      const run = as("u1");

      await expect(run("Document", "findMany")).rejects.toThrow("PDP down");
    });
  });

  describe("resource sync", () => {
    it("creates the instance in the default tenant after a create", async () => {
      const { as } = extension({ enableResourceSync: true });
      const run = as("u1");
      await run("Document", "create", { data: { title: "T" } }, { id: "d1", title: "T" });

      expect(sdk.create).toHaveBeenCalledWith({
        resource: "document",
        key: "d1",
        tenant: "default",
        attributes: {},
      });
    });

    it("syncs the record's attributes field to the configured tenant", async () => {
      const { as } = extension({ enableAttributeSync: true, defaultTenant: "t1" });
      const run = as("u1");
      await run("Document", "create", {}, { id: "d1", attributes: { level: 2 } });

      expect(sdk.create).toHaveBeenCalledWith({
        resource: "document",
        key: "d1",
        tenant: "t1",
        attributes: { level: 2 },
      });
    });

    it.each([
      ["bytes", new Uint8Array([1, 2])],
      ["a Decimal", { [Symbol.toStringTag]: "Decimal", digits: [5] }],
      ["a date", new Date(0)],
      ["a list", [1]],
      ["a string", "level 2"],
      ["null", null],
    ])("syncs no attributes from a field that holds %s", async (_name, attributes) => {
      const run = extension({ enableResourceSync: true }).as("u1");
      await run("Document", "update", { where: { id: "d1" } }, { id: "d1", attributes });

      expect(sdk.update).toHaveBeenCalledExactlyOnceWith("document:d1", { attributes: {} });
    });

    it("updates the instance after an update", async () => {
      const { as } = extension({ enableResourceSync: true });
      const run = as("u1");
      await run("Document", "update", { where: { id: "d1" } }, { id: "d1" });

      expect(sdk.update).toHaveBeenCalledWith("document:d1", { attributes: {} });
    });

    it("deletes the instance after a delete", async () => {
      const { as } = extension({ enableResourceSync: true });
      const run = as("u1");
      await run("Document", "delete", { where: { id: "d1" } }, { id: "d1" });

      expect(sdk.remove).toHaveBeenCalledWith("document:d1");
    });

    it.each([
      ["create", { data: { title: "T" } }, ["check", "write"]],
      ["update", { where: { id: "d1" }, data: { title: "T" } }, ["check", "check", "write"]],
      ["delete", { where: { id: "d1" } }, ["check", "write"]],
    ])("makes the checks of a %s before the write", async (operation, args, order) => {
      const events: string[] = [];
      sdk.check.mockImplementation(() => {
        events.push("check");
        return Promise.resolve(true);
      });
      const write = vi.fn<(args: QueryArgs) => Promise<unknown>>(() => {
        events.push("write");
        return Promise.resolve({ id: "d1" });
      });
      const { as } = extension({ enableResourceSync: true });
      await as("u1")("Document", operation, args, undefined, write);

      expect(events).toStrictEqual(order);
    });

    it("neither writes nor syncs when the check denies", async () => {
      sdk.check.mockResolvedValueOnce(false);
      const { as } = extension({ enableResourceSync: true });
      const write = vi.fn<(args: QueryArgs) => Promise<unknown>>();

      await expect(
        as("u1")("Document", "create", { data: { title: "T" } }, undefined, write),
      ).rejects.toThrow(PermitError);
      expect(write).not.toHaveBeenCalled();
      expect(sdk.create).not.toHaveBeenCalled();
    });

    it("syncs nothing for a result without an id or another operation", async () => {
      const { as } = extension({ enableResourceSync: true });
      const run = as("u1");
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
      const records = [
        { id: 1, title: "a" },
        { id: 2, title: "b" },
      ];
      const allowed = $permit.withUser("u1", () =>
        $permit.filterQueryResults("read", "document", records),
      );

      await expect(allowed).resolves.toStrictEqual([records[1]]);
      expect(sdk.bulkCheck.mock.lastCall?.[0]).toStrictEqual([
        expect.objectContaining({ user: "u1" }),
        expect.objectContaining({ user: "u1" }),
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
  });

  describe("debug logging", () => {
    it("logs each step with debug on, and nothing with it off", async () => {
      const info = vi.spyOn(logger, "info").mockReturnValue(logger);
      const quiet = extension({ enableResourceSync: true });
      await quiet.as("u1")("Document", "create", {}, { id: "d1" });

      expect(info).not.toHaveBeenCalled();

      const verbose = extension({ enableResourceSync: true, excludedModels: ["Log"] }, true);
      await verbose.run("Log", "findMany");
      await verbose.as("u1")("Document", "create", {}, { id: "d1" });
      const messages = info.mock.calls.map(([message]) => String(message));

      expect(messages).toStrictEqual(
        expect.arrayContaining([
          "[Permit] Intercepting findMany operation on Log",
          "[Permit] Skipping excluded model/operation: Log/findMany",
          "[Permit] Syncing create of document:d1 to Permit",
        ]),
      );
    });
  });
});

const shopModel: DataModel = {
  models: {
    Order: {
      fields: [
        { name: "id", kind: "scalar", type: "Int" },
        { name: "number", kind: "scalar", type: "String" },
        { name: "price", kind: "scalar", type: "Decimal" },
        { name: "items", kind: "object", type: "LineItem" },
      ],
    },
    LineItem: {
      fields: [
        { name: "id", kind: "scalar", type: "Int" },
        { name: "unitCost", kind: "scalar", type: "Int" },
        { name: "order", kind: "object", type: "Order" },
      ],
    },
  },
};

const fieldMasking = {
  Order: { fields: { price: "read_price" } },
  LineItem: { fields: { unitCost: "read_cost" }, strategy: "omit" as const },
};

function shop(options: Omit<PermitExtensionConfig, "permitConfig"> = {}) {
  return extension({ fieldMasking, ...options }, false, shopModel);
}

describe("field masking", () => {
  beforeEach(() => {
    sdk.check.mockResolvedValue(true);
  });

  it("masks with one permission lookup for every record in the result", async () => {
    sdk.getUserPermissions.mockResolvedValueOnce({
      "__tenant:default": { permissions: ["line_item:read_cost"] },
      "order:1": { permissions: ["order:read_price"] },
    });
    const { as } = shop();
    const run = as("u1");
    const orders = [
      { id: 1, price: 10, items: [{ id: 11, unitCost: 4 }] },
      { id: 2, price: 20, items: [{ id: 21, unitCost: 8 }] },
    ];
    const { result } = await run("Order", "findMany", { include: { items: true } }, orders);

    expect(result).toStrictEqual([
      { id: 1, price: 10, items: [{ id: 11, unitCost: 4 }] },
      { id: 2, price: null, items: [{ id: 21, unitCost: 8 }] },
    ]);
    expect(sdk.getUserPermissions).toHaveBeenCalledExactlyOnceWith(
      "u1",
      ["default"],
      ["order:1", "line_item:11", "order:2", "line_item:21"],
      ["order", "line_item"],
    );
  });

  it.each(["findUnique", "findFirstOrThrow", "create", "update", "upsert", "delete"])(
    "masks the record %s returns",
    async (operation) => {
      sdk.getUserPermissions.mockResolvedValueOnce({});
      const { as } = shop();
      const run = as("u1");
      const { result } = await run("Order", operation, {}, { id: 1, number: "A-1", price: 10 });

      expect(result).toStrictEqual({ id: 1, number: "A-1", price: null });
    },
  );

  it.each([
    ["$forUser", (client: TestClient, user: User) => client.forUser(user).run],
    ["withUser", (client: TestClient, user: User) => client.as(user)],
  ])("masks each user's result by their own permissions through %s", async (_api, scope) => {
    const permissions = new Map<unknown, unknown>([
      ["manager", { "__tenant:default": { permissions: ["order:read_price"] } }],
      ["sales", { "__tenant:default": { permissions: [] } }],
    ]);
    sdk.getUserPermissions.mockImplementation((user) => Promise.resolve(permissions.get(user)));
    const client = shop();
    const orders = [{ id: 1, price: 10 }];
    const [manager, sales] = await Promise.all([
      scope(client, "manager")("Order", "findMany", {}, orders),
      scope(client, "sales")("Order", "findMany", {}, orders),
    ]);

    expect([manager.result, sales.result]).toStrictEqual([
      [{ id: 1, price: 10 }],
      [{ id: 1, price: null }],
    ]);
  });

  it("masks the records left after data filtering", async () => {
    sdk.getUserPermissions
      .mockResolvedValueOnce({ "order:1": { permissions: ["order:read"] } })
      .mockResolvedValueOnce({});
    const { as } = shop({ enableDataFiltering: true });
    const run = as("u1");
    const { result, query } = await run("Order", "findMany", {}, [{ id: 1, price: 10 }]);

    expect(query).toHaveBeenCalledWith({ where: { id: { in: [1] } } });
    expect(result).toStrictEqual([{ id: 1, price: null }]);
  });

  it("masks every masked field when the permission lookup fails", async () => {
    const warn = vi.spyOn(logger, "warn").mockReturnValue(logger);
    sdk.getUserPermissions.mockRejectedValueOnce(new Error("PDP down"));
    const { as } = shop();
    const run = as("u1");
    const { result } = await run(
      "Order",
      "findFirst",
      {},
      { id: 1, price: 10, items: [{ id: 2, unitCost: 1 }] },
    );

    expect(result).toStrictEqual({ id: 1, price: null, items: [{ id: 2 }] });
    expect(warn).toHaveBeenCalledWith(
      "[Permit] Field masking: permission lookup for u1 failed, masking all masked fields of " +
        "findFirst on Order: PDP down",
    );
  });

  it("masks everything, with no lookup, when checks are off and no user is set", async () => {
    vi.spyOn(logger, "warn").mockReturnValue(logger);
    const { run } = shop({ enableAutomaticChecks: false });
    const { result } = await run("Order", "findUnique", {}, { id: 1, price: 10 });

    expect(result).toStrictEqual({ id: 1, price: null });
    expect(sdk.getUserPermissions).not.toHaveBeenCalled();
  });

  it("masks an excluded model's records too", async () => {
    sdk.getUserPermissions.mockResolvedValueOnce({});
    const { as } = shop({ excludedModels: ["Order"] });
    const run = as("u1");
    const { result } = await run("Order", "findMany", {}, [{ id: 1, price: 10 }]);

    expect(result).toStrictEqual([{ id: 1, price: null }]);
    expect(sdk.check).not.toHaveBeenCalled();
  });

  it.each([
    ["createMany", { count: 2 }],
    ["findMany", [{ id: 1, number: "A-1" }]],
  ])("skips the lookup when %s returns no masked field", async (operation, returned) => {
    const { as } = shop();
    const run = as("u1");
    const { result } = await run("Order", operation, {}, returned);

    expect(result).toStrictEqual(returned);
    expect(sdk.getUserPermissions).not.toHaveBeenCalled();
  });

  it("leaves results alone without fieldMasking", async () => {
    const { as } = extension({}, false, shopModel);
    const run = as("u1");
    const { result } = await run("Order", "findMany", {}, [{ id: 1, price: 10 }]);

    expect(result).toStrictEqual([{ id: 1, price: 10 }]);
    expect(sdk.getUserPermissions).not.toHaveBeenCalled();
  });

  it("rejects a masked field the schema lacks when the extension is applied", () => {
    expect(() =>
      extension({ fieldMasking: { Order: { fields: { prise: "read_price" } } } }, false, shopModel),
    ).toThrow('fieldMasking.Order: model Order has no field named "prise".');
  });

  describe("aggregates", () => {
    it("runs an aggregate over a masked field when a tenant role grants its action", async () => {
      sdk.getUserPermissions.mockResolvedValueOnce({
        "__tenant:default": { permissions: ["order:read_price"] },
      });
      const { as } = shop();
      const run = as("u1");
      const { result } = await run(
        "Order",
        "aggregate",
        { _sum: { price: true } },
        { _sum: { price: 30 } },
      );

      expect(result).toStrictEqual({ _sum: { price: 30 } });
      expect(sdk.getUserPermissions).toHaveBeenCalledWith("u1", ["default"], undefined, ["order"]);
    });

    it("refuses an aggregate over a masked field granted only on single records", async () => {
      sdk.getUserPermissions.mockResolvedValueOnce({
        "order:1": { permissions: ["order:read_price"] },
      });
      const { as } = shop();
      const run = as("u1");
      const query = vi.fn<(args: QueryArgs) => Promise<unknown>>();

      await expect(run("Order", "groupBy", { by: ["price"] }, [], query)).rejects.toThrow(
        new PermitError(
          "Field masking: groupBy on Order reads the masked field(s) price, and user u1 has no " +
            "role in tenant default that grants order:read_price.",
        ),
      );
      expect(query).not.toHaveBeenCalled();
    });

    it("refuses an aggregate over a masked field when the lookup fails", async () => {
      sdk.getUserPermissions.mockRejectedValueOnce(new Error("PDP down"));
      const { as } = shop();
      const run = as("u1");

      await expect(run("Order", "aggregate", { _avg: { price: true } })).rejects.toThrow(
        "Field masking: could not look up u1's permissions for aggregate on Order, " +
          "so it is refused.",
      );
    });

    it("refuses an aggregate over a masked field without a user", async () => {
      const { run } = shop({ enableAutomaticChecks: false });

      await expect(run("Order", "count", { select: { price: true } })).rejects.toThrow(
        "Field masking: count on Order reads the masked field(s) price, and no user is set.",
      );
    });

    it("runs an aggregate that reads no masked field without a lookup", async () => {
      const { as } = shop();
      const run = as("u1");
      const { result } = await run("Order", "count", { where: { number: "A-1" } }, 1);

      expect(result).toBe(1);
      expect(sdk.getUserPermissions).not.toHaveBeenCalled();
    });
  });
});
