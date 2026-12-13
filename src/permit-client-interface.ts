import type { Action, Context, Resource, User } from "#src/permission-models.js";

export interface IPermitClient {
  check(user: User, action: Action, resource: Resource, context?: Context): Promise<boolean>;
  enforceCheck(user: User, action: Action, resource: Resource, context?: Context): Promise<void>;
}
