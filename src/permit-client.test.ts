import type { Permit } from "permitio";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PermitError } from "#src/errors.js";
import { PermitClient } from "#src/permit-client.js";
import type { IPermitConfig } from "#src/permit-config.js";

const sdk = vi.hoisted(() => ({
  constructorArgs: [] as unknown[],
  check: vi.fn<(...args: unknown[]) => Promise<boolean>>(),
  bulkCheck: vi.fn<(...args: unknown[]) => Promise<boolean[]>>(),
  getUserPermissions: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  tenantsList: vi.fn<() => Promise<unknown>>(),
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
      tenants: { list: sdk.tenantsList },
      resourceInstances: { create: sdk.create, update: sdk.update, delete: sdk.remove },
    };
    constructor(config: unknown) {
      sdk.constructorArgs.push(config);
    }
  } as unknown as typeof Permit,
}));

const baseConfig: IPermitConfig = { token: "test-token", pdp: "http://localhost:7766" };

function client(config: Partial<IPermitConfig> = {}): PermitClient {
  return new PermitClient({ ...baseConfig, ...config });
}

describe(PermitClient, () => {
  beforeEach(() => {
    sdk.constructorArgs.length = 0;
    sdk.tenantsList.mockResolvedValue([{ key: "default" }]);
    sdk.check.mockResolvedValue(true);
  });

  describe("construction", () => {
    it("passes the token and PDP, and no logger or API URL unless set", () => {
      client();

      expect(sdk.constructorArgs).toStrictEqual([
        { token: "test-token", pdp: "http://localhost:7766", throwOnError: false },
      ]);
    });

    it("passes the API URL, debug logging and throwOnError when set", () => {
      client({ apiUrl: "https://api.example.test", debug: true, throwOnError: true });

      expect(sdk.constructorArgs).toStrictEqual([
        {
          token: "test-token",
          pdp: "http://localhost:7766",
          apiUrl: "https://api.example.test",
          log: { level: "debug" },
          throwOnError: true,
        },
      ]);
    });
  });

  describe("check", () => {
    it("returns the PDP's answer for the same arguments", async () => {
      sdk.check.mockResolvedValueOnce(false);
      const context = { ip: "10.0.0.1" };

      await expect(client().check("u1", "read", "document", context)).resolves.toBe(false);
      expect(sdk.check).toHaveBeenCalledWith("u1", "read", "document", context);
    });

    it("returns false when the PDP call fails", async () => {
      sdk.check.mockRejectedValueOnce(new Error("PDP down"));

      await expect(client().check("u1", "read", "document")).resolves.toBe(false);
    });

    it("throws a PermitError with the cause when throwOnError is set", async () => {
      const cause = new Error("PDP down");
      sdk.check.mockRejectedValueOnce(cause);
      const error: unknown = await client({ throwOnError: true })
        .check("u1", "read", "document")
        .catch((error_: unknown) => error_);

      expect(error).toBeInstanceOf(PermitError);
      expect(error).toMatchObject({ message: "Permission check failed: PDP down", cause });
    });

    it("fails when the API key did not work and throwOnError is set", async () => {
      sdk.tenantsList.mockRejectedValueOnce(new Error("401"));

      await expect(client({ throwOnError: true }).check("u1", "read", "document")).rejects.toThrow(
        "Permit SDK is not properly initialized",
      );
      expect(sdk.check).not.toHaveBeenCalled();
    });

    it("still asks the PDP when the API key did not work and throwOnError is not set", async () => {
      sdk.tenantsList.mockRejectedValueOnce(new Error("401"));

      await expect(client().check("u1", "read", "document")).resolves.toBe(true);
    });
  });

  describe("enforceCheck", () => {
    it("resolves when allowed", async () => {
      await expect(client().enforceCheck("u1", "read", "document")).resolves.toBeUndefined();
    });

    it("throws a PermitError naming the user, action and resource when denied", async () => {
      sdk.check.mockResolvedValueOnce(false);

      await expect(
        client().enforceCheck({ key: "u1" }, "update", { type: "document", key: "d1" }),
      ).rejects.toThrow(
        new PermitError("Permission denied: User u1 is not allowed to update on document:d1"),
      );
    });
  });

  describe("getAllowedResourceIds", () => {
    it("keeps the instances of the type that grant the action", async () => {
      sdk.getUserPermissions.mockResolvedValueOnce({
        "document:1": { permissions: ["document:read"] },
        "document:2": { permissions: ["document:update"] },
        "folder:3": { permissions: ["document:read", "folder:read"] },
        "document:4:draft": { permissions: ["document:read"] },
        "__tenant:default": { permissions: ["document:read"] },
        document: { permissions: ["document:read"] },
      });

      await expect(
        client().getAllowedResourceIds({ key: "u1" }, "document", "read"),
      ).resolves.toStrictEqual(["1"]);
      expect(sdk.getUserPermissions).toHaveBeenCalledWith("u1", undefined, undefined, undefined);
    });

    it("propagates a failed lookup", async () => {
      sdk.getUserPermissions.mockRejectedValueOnce(new Error("PDP down"));

      await expect(client().getAllowedResourceIds("u1", "document", "read")).rejects.toThrow(
        "PDP down",
      );
    });
  });

  describe("filterObjects", () => {
    it("sends one bulk check of the records' keys and keeps the allowed records", async () => {
      sdk.bulkCheck.mockResolvedValueOnce([true, false, true]);
      const records = [1, 2, 3].map((id) => ({ type: "document", id, title: `Title ${id}` }));
      const document = { type: "document", tenant: "default" };

      await expect(client().filterObjects("u1", "read", records)).resolves.toStrictEqual([
        records[0],
        records[2],
      ]);
      expect(sdk.bulkCheck).toHaveBeenCalledExactlyOnceWith([
        { user: "u1", action: "read", resource: { ...document, key: "1" } },
        { user: "u1", action: "read", resource: { ...document, key: "2" } },
        { user: "u1", action: "read", resource: { ...document, key: "3" } },
      ]);
    });

    it("checks in the given tenant, and keeps a key with a colon whole", async () => {
      sdk.bulkCheck.mockResolvedValueOnce([true]);
      await client().filterObjects("u1", "read", [{ type: "document", id: "a:b" }], "acme");

      expect(sdk.bulkCheck).toHaveBeenCalledExactlyOnceWith([
        { user: "u1", action: "read", resource: { type: "document", key: "a:b", tenant: "acme" } },
      ]);
    });
  });

  describe("resource sync", () => {
    it("creates the instance in the tenant with its attributes", async () => {
      sdk.create.mockResolvedValueOnce({ key: "d1" });
      await client().syncResourceInstanceCreate("document", "d1", "acme-tenant", { title: "T" });

      expect(sdk.create).toHaveBeenCalledWith({
        resource: "document",
        key: "d1",
        tenant: "acme-tenant",
        attributes: { title: "T" },
      });
    });

    it("creates in the default tenant with no attributes by default", async () => {
      sdk.create.mockResolvedValueOnce({ key: "d1" });
      await client().syncResourceInstanceCreate("document", "d1");

      expect(sdk.create).toHaveBeenCalledWith({
        resource: "document",
        key: "d1",
        tenant: "default",
        attributes: {},
      });
    });

    it("updates the instance's attributes", async () => {
      sdk.update.mockResolvedValueOnce({ key: "d1" });
      await client().syncResourceInstanceUpdate("document", "d1", { title: "New" });

      expect(sdk.update).toHaveBeenCalledWith("document:d1", { attributes: { title: "New" } });
    });

    it("deletes the instance", async () => {
      sdk.remove.mockResolvedValueOnce();
      await client().syncResourceInstanceDelete("document", "d1");

      expect(sdk.remove).toHaveBeenCalledWith("document:d1");
    });

    it.each([
      ["create", (permit: PermitClient) => permit.syncResourceInstanceCreate("document", "d1")],
      ["update", (permit: PermitClient) => permit.syncResourceInstanceUpdate("document", "d1")],
      ["delete", (permit: PermitClient) => permit.syncResourceInstanceDelete("document", "d1")],
    ] as const)("propagates a failed %s", async (operation, sync) => {
      const failing = { create: sdk.create, update: sdk.update, delete: sdk.remove }[operation];
      failing.mockRejectedValueOnce(new Error("API down"));

      await expect(sync(client())).rejects.toThrow("API down");
    });
  });
});
