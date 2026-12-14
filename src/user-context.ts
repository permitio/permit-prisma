import { AsyncLocalStorage } from "node:async_hooks";

import type { User } from "#src/permission-models.js";

/**
 * The user that `withUser` scopes. A user scoped with {@link UserContext.run} applies to every
 * query its callback starts, and only to those, so concurrent requests on one Prisma client each
 * keep their own user.
 */
export class UserContext {
  private readonly scoped = new AsyncLocalStorage<User>();

  /**
   * Runs the callback, and every query it starts, as the user. The callback's result is awaited
   * inside the scope: a Prisma query only runs once it is awaited, so a callback that returns
   * one unawaited still runs it as the user.
   */
  run<T>(user: User, callback: () => T | PromiseLike<T>): Promise<T> {
    return this.scoped.run(user, async () => await callback());
  }

  /** The user of the enclosing {@link UserContext.run}, or `undefined` outside one. */
  current(): User | undefined {
    return this.scoped.getStore();
  }
}
