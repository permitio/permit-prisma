/* oxlint-disable max-classes-per-file -- Each mocked module needs its own constructor. */
import type { AsyncLocalStorage } from "node:async_hooks";

import type { Permit } from "permitio";
import { describe, expect, it, vi } from "vitest";

import { createPermitClientExtension } from "#src/extension.js";
import type { OperationParams } from "#src/extension.js";
import type { User } from "#src/permission-models.js";

// A runtime without AsyncLocalStorage, as some edge runtimes are: $forUser must not need it.

const check = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<boolean>>());

vi.mock(import("node:async_hooks"), () => ({
  AsyncLocalStorage: class {
    run(): never {
      throw new Error("AsyncLocalStorage is not available");
    }

    getStore(): never {
      throw new Error("AsyncLocalStorage is not available");
    }
  } as unknown as typeof AsyncLocalStorage,
}));

vi.mock(import("permitio"), () => ({
  Permit: class {
    check = check;
    api = { tenants: { list: () => Promise.resolve([]) } };
  } as unknown as typeof Permit,
}));

interface Definition {
  client: {
    $forUser(this: unknown, user: User): Definition;
    $permit: { withUser<T>(user: User, callback: () => T): Promise<T> };
  };
  query: { $allModels: { $allOperations(params: OperationParams): Promise<unknown> } };
}

function definition(): Definition {
  const factory = createPermitClientExtension({
    permitConfig: { token: "test-token", pdp: "http://localhost:7766" },
    enableAutomaticChecks: true,
  }) as unknown as (client: object) => Definition;
  return factory({ $extends: (value: unknown) => value, _runtimeDataModel: { models: {} } });
}

describe("without AsyncLocalStorage", () => {
  it("checks a $forUser client's queries as its user", async () => {
    check.mockResolvedValueOnce(true);
    const base = definition();
    const alice = base.client.$forUser.call(base, "alice");
    const query = vi.fn<(args: unknown) => Promise<unknown>>(() => Promise.resolve([]));
    await alice.query.$allModels.$allOperations({
      model: "Document",
      operation: "findMany",
      args: {},
      query,
    });

    expect(check.mock.calls).toStrictEqual([
      ["alice", "read", { type: "document", tenant: "default" }, undefined],
    ]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("fails withUser with the runtime's error", () => {
    const base = definition();

    expect(() => base.client.$permit.withUser("alice", () => 1)).toThrow(
      "AsyncLocalStorage is not available",
    );
  });
});
