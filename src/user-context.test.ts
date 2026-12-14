import { describe, expect, it } from "vitest";

import { UserContext } from "#src/user-context.js";

/** A thenable that, like a Prisma query, does its work only when awaited. */
function lazyRead(users: UserContext): PromiseLike<unknown> {
  return {
    // The test needs a thenable that defers its work until awaited, as a Prisma query does.
    // oxlint-disable-next-line unicorn/no-thenable
    then: (onFulfilled, onRejected) =>
      Promise.resolve(users.current()).then(onFulfilled, onRejected),
  };
}

describe(UserContext, () => {
  it("has no user until one is set", () => {
    expect(new UserContext().current()).toBeUndefined();
  });

  it("returns the default user outside run", () => {
    const users = new UserContext();
    users.setDefault("fallback");

    expect(users.current()).toBe("fallback");
  });

  it("returns the scoped user inside run, over the default", async () => {
    const users = new UserContext();
    users.setDefault("fallback");

    await expect(users.run("alice", () => users.current())).resolves.toBe("alice");
    expect(users.current()).toBe("fallback");
  });

  it("runs a lazy result the callback returns as the scoped user", async () => {
    const users = new UserContext();
    users.setDefault("fallback");

    await expect(users.run("alice", () => lazyRead(users))).resolves.toBe("alice");
  });

  it("rejects with the callback's error", async () => {
    const users = new UserContext();

    await expect(
      users.run("alice", () => {
        throw new Error("query failed");
      }),
    ).rejects.toThrow("query failed");
  });
});
