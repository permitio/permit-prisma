import { AsyncLocalStorage } from "node:async_hooks";

import type { User } from "#src/permission-models.js";

/**
 * The user the extension checks queries as. A user scoped with {@link UserContext.run} applies to
 * every query its callback starts, and only to those, so concurrent requests on one Prisma client
 * each keep their own user. The default user, set with {@link UserContext.setDefault}, applies
 * wherever no scoped user is.
 */
export class UserContext {
  private readonly scoped = new AsyncLocalStorage<User>();
  private fallback: User | undefined;

  /**
   * Runs the callback, and every query it starts, as the user. The callback's result is awaited
   * inside the scope: a Prisma query only runs once it is awaited, so a callback that returns
   * one unawaited still runs it as the user.
   */
  run<T>(user: User, callback: () => T | PromiseLike<T>): Promise<T> {
    return this.scoped.run(user, async () => await callback());
  }

  /** Sets the user for queries that run outside {@link UserContext.run}. */
  setDefault(user: User): void {
    this.fallback = user;
  }

  /** The scoped user, else the default user, else `undefined`. */
  current(): User | undefined {
    return this.scoped.getStore() ?? this.fallback;
  }
}
