import { Prisma } from "@prisma/client/extension";

import { PermitClient, resourceLabel, userKey } from "#src/permit-client.js";
import type { FilterableResource } from "#src/permit-client.js";
import type { Action, Attributes, Context, Resource, User } from "#src/permission-models.js";
import type { PermitExtensionConfig } from "#src/extension-config.js";
import type { IPermitClient } from "#src/permit-client-interface.js";
import { PermitError } from "#src/errors.js";
import {
  AGGREGATE_OPERATIONS,
  aggregatedMaskedFields,
  collectMaskedInstances,
  decideFromPermissions,
  maskResult,
  readDataModel,
  RECORD_OPERATIONS,
  validateFieldMasking,
} from "#src/field-masking.js";
import type { DataModel, MaskingContext } from "#src/field-masking.js";
import { logger } from "#src/logger.js";
import {
  createResourceObject,
  getResourceIdForSync,
  mapModelToResourceType,
  mapOperationToAction,
  toRecordIds,
} from "#src/prisma-mapping.js";
import type { QueryArgs } from "#src/prisma-mapping.js";
import { UserContext } from "#src/user-context.js";

/** What Prisma passes to a `$allOperations` query extension. */
export interface OperationParams {
  model: string;
  operation: string;
  args: QueryArgs;
  /**
   * Runs the operation with the given arguments. A method, so Prisma's own `query`, which takes
   * its stricter argument type, is accepted: the extension only adds a `where` clause.
   */
  query(args: QueryArgs): Promise<unknown>;
}

interface ExtensionState {
  config: PermitExtensionConfig;
  permitClient: PermitClient;
  users: UserContext;
  /** The types of the models' `id` fields, for `enableDataFiltering`. */
  dataModel: DataModel | undefined;
  masking: MaskingContext | undefined;
}

function debug(config: PermitExtensionConfig, message: string): void {
  if (config.permitConfig.debug === true) {
    logger.info(message);
  }
}

function describe(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function tenantOf(config: PermitExtensionConfig): string {
  return config.defaultTenant ?? "default";
}

async function filterFindMany(
  state: ExtensionState,
  user: User,
  { model, args, query }: OperationParams,
): Promise<unknown> {
  const { config, permitClient, dataModel } = state;
  const resourceType = mapModelToResourceType(model, config.resourceTypeMapping);
  const allowedKeys = await permitClient.getAllowedResourceIds(user, resourceType, "read");
  const idField = dataModel?.models[model]?.fields.find((field) => field.name === "id");
  const allowedIds = toRecordIds(allowedKeys, idField?.type);
  if (allowedIds.length === 0) {
    debug(config, `[Permit] ReBAC filter: user has no access to any ${resourceType}`);
    return [];
  }
  const idFilter = { id: { in: allowedIds } };
  args.where = args.where === undefined ? idFilter : { AND: [args.where, idFilter] };
  debug(config, `[Permit] ReBAC filter applied to ${model}, allowed IDs: ${allowedIds.join(", ")}`);
  return query(args);
}

function enforce(config: PermitExtensionConfig, allowed: boolean, denial: string): void {
  if (!allowed) {
    debug(config, `[Permit] ${denial}`);
    throw new PermitError(denial);
  }
}

/** Asks the PDP whether the user may run the operation, and throws if not. */
async function enforceOperation(
  { config, permitClient }: ExtensionState,
  user: User,
  { model, operation, args }: Omit<OperationParams, "query">,
): Promise<void> {
  const action = mapOperationToAction(operation);
  const resourceType = mapModelToResourceType(model, config.resourceTypeMapping);
  const resource = {
    ...createResourceObject(resourceType, operation, args),
    tenant: tenantOf(config),
  };
  debug(
    config,
    `[Permit] Checking permission: ${describe(user)} -> ${action} -> ${describe(resource)}`,
  );
  enforce(
    config,
    await permitClient.check(user, action, resource),
    `Permission denied: User ${userKey(user)} is not allowed to perform ${action} operation ` +
      `on ${resourceLabel(resource)} resource`,
  );
}

/** The `attributes` field of a returned record, the attributes a synced instance gets. */
function recordAttributes(result: unknown): Attributes {
  if (typeof result !== "object" || result === null || !("attributes" in result)) {
    return {};
  }
  const { attributes } = result;
  if (typeof attributes !== "object" || attributes === null || Array.isArray(attributes)) {
    return {};
  }
  return { ...attributes };
}

/** Syncs the instance a create, update or delete wrote to Permit, once the write has run. */
async function syncResource(
  config: PermitExtensionConfig,
  permitClient: PermitClient,
  operation: string,
  resourceType: string,
  result: unknown,
): Promise<void> {
  const resourceKey = getResourceIdForSync(result, operation);
  if (resourceKey === null) {
    return;
  }
  debug(config, `[Permit] Syncing ${operation} of ${resourceType}:${resourceKey} to Permit`);
  const tenant = tenantOf(config);
  const attributes = recordAttributes(result);
  if (operation === "create") {
    await permitClient.syncResourceInstanceCreate(resourceType, resourceKey, tenant, attributes);
  } else if (operation === "update") {
    await permitClient.syncResourceInstanceUpdate(resourceType, resourceKey, attributes);
  } else if (operation === "delete") {
    await permitClient.syncResourceInstanceDelete(resourceType, resourceKey);
  }
}

/**
 * Checks one operation as the user before it runs, then runs it, and syncs a write to Permit
 * after it.
 */
async function checkAndRun(
  state: ExtensionState,
  params: OperationParams,
  user: User | undefined,
): Promise<unknown> {
  const { config, permitClient } = state;
  const { model, operation, args, query } = params;
  if (config.enableAutomaticChecks !== true) {
    return query(args);
  }
  debug(config, `[Permit] Intercepting ${operation} operation on ${model}`);
  if (
    config.excludedModels?.includes(model) === true ||
    config.excludedOperations?.includes(operation) === true
  ) {
    debug(config, `[Permit] Skipping excluded model/operation: ${model}/${operation}`);
    return query(args);
  }

  if (user === undefined) {
    throw new PermitError(
      `No user set for ${operation} on ${model}: query through prisma.$forUser(user) or ` +
        "inside prisma.$permit.withUser(user, callback), or exclude the model or operation.",
    );
  }
  if (config.enableDataFiltering === true && operation === "findMany") {
    return filterFindMany(state, user, params);
  }

  await enforceOperation(state, user, { model, operation, args });
  if (operation === "upsert") {
    // It creates the record if there is none, which takes the permission to create.
    await enforceOperation(state, user, {
      model,
      operation: "create",
      args: { data: args["create"] },
    });
  }

  const result = await query(args);
  if (
    (config.enableResourceSync === true || config.enableAttributeSync === true) &&
    ["create", "update", "delete"].includes(operation)
  ) {
    const resourceType = mapModelToResourceType(model, config.resourceTypeMapping);
    await syncResource(config, permitClient, operation, resourceType, result);
  }
  return result;
}

/**
 * Refuses an aggregate, groupBy or count that reads a masked field, unless a role in the tenant
 * grants the field's action on the whole resource type: an aggregate spans records, so a
 * permission on single records cannot allow it.
 */
async function guardAggregate(
  state: ExtensionState,
  masking: MaskingContext,
  { model, operation, args }: OperationParams,
  user: User | undefined,
): Promise<void> {
  const rule = masking.config[model];
  if (rule === undefined || !AGGREGATE_OPERATIONS.has(operation)) {
    return;
  }
  const fields = aggregatedMaskedFields(args, rule);
  if (fields.length === 0) {
    return;
  }
  const resourceType = masking.resourceType(model);
  const denial = (reason: string): PermitError =>
    new PermitError(
      `Field masking: ${operation} on ${model} reads the masked field(s) ${fields.join(", ")}, ` +
        `and ${reason}`,
    );
  if (user === undefined) {
    throw denial("no user is set.");
  }
  const tenant = tenantOf(state.config);
  let permissions: Awaited<ReturnType<PermitClient["getUserPermissions"]>>;
  try {
    permissions = await state.permitClient.getUserPermissions(userKey(user), [tenant], undefined, [
      resourceType,
    ]);
  } catch (error) {
    throw new PermitError(
      `Field masking: could not look up ${userKey(user)}'s permissions for ${operation} on ` +
        `${model}, so it is refused.`,
      { cause: error },
    );
  }
  const decide = decideFromPermissions(permissions, tenant);
  const denied = fields.filter((field) => {
    const action = rule.fields[field];
    return action === undefined || !decide(resourceType, undefined, action);
  });
  if (denied.length > 0) {
    throw denial(
      `user ${userKey(user)} has no role in tenant ${tenant} that grants ` +
        `${denied.map((field) => `${resourceType}:${String(rule.fields[field])}`).join(", ")}.`,
    );
  }
}

/**
 * Masks the fields the user may not read in a query result, nested relations included, with one
 * `getUserPermissions` call for the records in it. When there is no user, or the lookup fails,
 * every masked field is masked.
 */
async function maskFields(
  state: ExtensionState,
  masking: MaskingContext,
  { model, operation }: OperationParams,
  { user, result }: { user: User | undefined; result: unknown },
): Promise<unknown> {
  if (!RECORD_OPERATIONS.has(operation)) {
    return result;
  }
  const instances = collectMaskedInstances(result, model, masking);
  if (instances.resourceTypes.size === 0) {
    return result;
  }
  const tenant = tenantOf(state.config);
  let permissions: Awaited<ReturnType<PermitClient["getUserPermissions"]>> | undefined;
  if (user === undefined) {
    logger.warn(`[Permit] Field masking: no user set for ${operation} on ${model}; masking all.`);
  } else {
    try {
      permissions = await state.permitClient.getUserPermissions(
        userKey(user),
        [tenant],
        [...instances.resourceKeys],
        [...instances.resourceTypes],
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      logger.warn(
        `[Permit] Field masking: permission lookup for ${userKey(user)} failed, masking all ` +
          `masked fields of ${operation} on ${model}: ${reason}`,
      );
    }
  }
  return maskResult(result, model, masking, decideFromPermissions(permissions, tenant));
}

/**
 * Checks, filters, syncs and masks one Prisma operation as the user. Both `$forUser` clients
 * and `withUser` callbacks run their queries through it.
 */
async function handleOperation(
  state: ExtensionState,
  params: OperationParams,
  user: User | undefined,
): Promise<unknown> {
  const { masking } = state;
  if (masking !== undefined) {
    await guardAggregate(state, masking, params, user);
  }
  const result = await checkAndRun(state, params, user);
  return masking === undefined ? result : maskFields(state, masking, params, { user, result });
}

/**
 * The query extension that sends every operation through {@link handleOperation}, as the user
 * `currentUser` returns when the operation starts.
 */
function permitQueries(state: ExtensionState, currentUser: () => User | undefined) {
  return {
    $allModels: {
      $allOperations({ model, operation, args, query }: OperationParams) {
        return handleOperation(state, { model, operation, args, query }, currentUser());
      },
    },
  };
}

function maskingContext(
  config: PermitExtensionConfig,
  client: unknown,
): MaskingContext | undefined {
  const { fieldMasking } = config;
  if (fieldMasking === undefined) {
    return undefined;
  }
  const dataModel = readDataModel(client);
  validateFieldMasking(fieldMasking, dataModel);
  return {
    config: fieldMasking,
    dataModel,
    resourceType: (model) => mapModelToResourceType(model, config.resourceTypeMapping),
  };
}

/**
 * Builds the Prisma Client extension that checks every query with Permit.
 *
 * @param config - The Permit connection and which checks, filters, syncs and masks to run.
 * @returns The extension, for `prisma.$extends(...)`.
 * @throws TypeError when `permitConfig` has a token or URL the Permit SDK rejects.
 * @throws Error from `$extends` when `fieldMasking` names a model or field the schema lacks.
 */
export function createPermitClientExtension(config: PermitExtensionConfig) {
  const permitClient = new PermitClient(config.permitConfig);
  const users = new UserContext();

  return Prisma.defineExtension((client) => {
    const state: ExtensionState = {
      config,
      permitClient,
      users,
      dataModel: config.enableDataFiltering === true ? readDataModel(client) : undefined,
      masking: maskingContext(config, client),
    };
    const extend = (currentUser: () => User | undefined) => {
      const extended = client.$extends({
        name: "permit-prisma",
        client: {
          /**
           * A client whose queries, and `$permit` methods, all run as the user, without
           * AsyncLocalStorage. Its user wins over an enclosing `withUser`.
           *
           * @throws PermitError when another extension was applied after this one: the scoped
           * client is built from the client this extension was applied to, and would lack it.
           */
          $forUser<T>(this: T, user: User): T {
            if ((this as unknown) !== extended) {
              throw new PermitError(
                "$forUser() needs the Permit extension applied last: apply other extensions " +
                  "before createPermitClientExtension(), or start the transaction from the " +
                  "$forUser() client.",
              );
            }
            return extend(() => user) as T;
          },
          $permit: {
            client: permitClient,
            check(
              user: User,
              action: Action,
              resource: Resource,
              context?: Context,
            ): Promise<boolean> {
              return permitClient.check(user, action, resource, context);
            },
            enforceCheck(
              user: User,
              action: Action,
              resource: Resource,
              context?: Context,
            ): Promise<void> {
              return permitClient.enforceCheck(user, action, resource, context);
            },
            /**
             * Runs the callback, and every query it starts on this client, as the user, and
             * resolves to its result. Concurrent callbacks each keep their own user. Uses
             * AsyncLocalStorage (Node.js); await every query inside the callback.
             */
            withUser<T>(user: User, callback: () => T | PromiseLike<T>): Promise<T> {
              return users.run(user, callback);
            },
            getPermitClient(): IPermitClient {
              return permitClient;
            },
            getConfig(): PermitExtensionConfig {
              return config;
            },
            getAllowedResourceIds(
              userId: string,
              resourceType: string,
              action: Action,
            ): Promise<string[]> {
              return permitClient.getAllowedResourceIds(userId, resourceType, action);
            },
            async filterQueryResults<T extends { id: unknown }>(
              action: Action,
              resourceType: string,
              results: T[],
            ): Promise<T[]> {
              const user = currentUser();
              if (user === undefined) {
                throw new PermitError("No user set for permission filtering");
              }
              const resources = results.map((result) => ({
                type: resourceType,
                id: result.id,
                result,
              })) satisfies (FilterableResource & { result: T })[];
              const allowed = await permitClient.filterObjects(
                user,
                action,
                resources,
                tenantOf(config),
              );
              return allowed.map((resource) => resource.result);
            },
          },
        },
        query: permitQueries(state, currentUser),
      });
      return extended;
    };
    return extend(() => users.current());
  });
}
