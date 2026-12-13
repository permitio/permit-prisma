import { Prisma } from "@prisma/client/extension";

import { PermitClient, resourceLabel, userKey } from "#src/permit-client.js";
import type { FilterableResource } from "#src/permit-client.js";
import type { Action, Attributes, Context, Resource, User } from "#src/permission-models.js";
import type { PermitExtensionConfig } from "#src/extension-config.js";
import type { IPermitClient } from "#src/permit-client-interface.js";
import { PermitError } from "#src/errors.js";
import { logger } from "#src/logger.js";
import {
  createResourceObject,
  getResourceIdForSync,
  mapModelToResourceType,
  mapOperationToAction,
} from "#src/prisma-mapping.js";
import type { QueryArgs, ResourceObject } from "#src/prisma-mapping.js";

/** What Prisma passes to a `$allOperations` query extension. */
export interface OperationParams {
  model: string;
  operation: string;
  args: QueryArgs;
  query: (args: QueryArgs) => Promise<unknown>;
}

interface ExtensionState {
  config: PermitExtensionConfig;
  permitClient: PermitClient;
  currentUser: User | undefined;
}

function debug(config: PermitExtensionConfig, message: string): void {
  if (config.permitConfig.debug === true) {
    logger.info(message);
  }
}

function describe(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

async function filterFindMany(
  state: ExtensionState,
  user: User,
  { model, args, query }: OperationParams,
): Promise<unknown> {
  const { config, permitClient } = state;
  const resourceType = mapModelToResourceType(model, config.resourceTypeMapping);
  const allowedIds = await permitClient.getAllowedResourceIds(user, resourceType, "read");
  if (allowedIds.length === 0) {
    debug(config, `[Permit] ReBAC filter: user has no access to any ${resourceType}`);
    return [];
  }
  const idFilter = { id: { in: allowedIds } };
  args.where = args.where === undefined ? idFilter : { AND: [args.where, idFilter] };
  debug(
    config,
    `[Permit] ReBAC filter applied to ${model}, allowed IDs: ${JSON.stringify(allowedIds)}`,
  );
  return query(args);
}

function enforce(config: PermitExtensionConfig, allowed: boolean, denial: string): void {
  if (!allowed) {
    debug(config, `[Permit] ${denial}`);
    throw new PermitError(denial);
  }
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

async function syncResource(
  state: ExtensionState,
  user: User,
  operation: string,
  resourceType: string,
  result: unknown,
): Promise<void> {
  const { config, permitClient } = state;
  const resourceKey = getResourceIdForSync(result, operation);
  if (resourceKey === null) {
    return;
  }
  const action = mapOperationToAction(operation);
  const resource: ResourceObject = { type: resourceType, key: resourceKey };
  debug(
    config,
    `[Permit] Checking ReBAC mutation permission: ${describe(user)} -> ${action} -> ${JSON.stringify(resource)}`,
  );
  enforce(
    config,
    await permitClient.check(user, action, resource),
    `ReBAC Permission denied: User ${userKey(user)} is not allowed to perform ${action} ` +
      `operation on ${resourceType}:${resourceKey} resource`,
  );

  const tenant = config.defaultTenant ?? "default";
  const attributes = recordAttributes(result);
  if (operation === "create") {
    await permitClient.syncResourceInstanceCreate(resourceType, resourceKey, tenant, attributes);
  } else if (operation === "update") {
    await permitClient.syncResourceInstanceUpdate(resourceType, resourceKey, attributes);
  } else if (operation === "delete") {
    await permitClient.syncResourceInstanceDelete(resourceType, resourceKey);
  }
}

/** The `$allOperations` query hook: checks, filters and syncs one Prisma operation. */
export async function handleOperation(
  state: ExtensionState,
  params: OperationParams,
): Promise<unknown> {
  const { config, permitClient } = state;
  const { model, operation, args, query } = params;
  if (config.enableAutomaticChecks !== true) {
    return query(args);
  }
  debug(config, `[Permit] Intercepting ${operation} operation on ${model}`);

  const user = state.currentUser;
  if (user === undefined) {
    debug(config, "[Permit] No user provided, skipping permission check");
    return query(args);
  }
  if (config.enableDataFiltering === true && operation === "findMany") {
    return filterFindMany(state, user, params);
  }
  if (
    config.excludedModels?.includes(model) === true ||
    config.excludedOperations?.includes(operation) === true
  ) {
    debug(config, `[Permit] Skipping excluded model/operation: ${model}/${operation}`);
    return query(args);
  }

  const action = mapOperationToAction(operation);
  const resourceType = mapModelToResourceType(model, config.resourceTypeMapping);
  const resource = createResourceObject(resourceType, args);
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

  const result = await query(args);
  if (
    (config.enableResourceSync === true || config.enableAttributeSync === true) &&
    ["create", "update", "delete"].includes(operation)
  ) {
    await syncResource(state, user, operation, resourceType, result);
  }
  return result;
}

/**
 * Builds the Prisma Client extension that checks every query with Permit.
 *
 * @param config - The Permit connection and which checks, filters and syncs to run.
 * @returns The extension, for `prisma.$extends(...)`.
 */
export function createPermitClientExtension(config: PermitExtensionConfig) {
  const permitClient = new PermitClient(config.permitConfig);
  const state: ExtensionState = { config, permitClient, currentUser: undefined };

  return Prisma.defineExtension({
    name: "permit-prisma",
    client: {
      $permit: {
        client: permitClient,
        check(user: User, action: Action, resource: Resource, context?: Context): Promise<boolean> {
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
        setUser(user: User): { $permitContext: { user: User } } {
          state.currentUser = user;
          return { $permitContext: { user } };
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
          const user = state.currentUser;
          if (user === undefined) {
            throw new PermitError("No user set for permission filtering");
          }
          const resources = results.map((result) => ({
            type: resourceType,
            id: result.id,
            attributes: { ...result },
            result,
          })) satisfies (FilterableResource & { result: T })[];
          const allowed = await permitClient.filterObjects(user, action, resources);
          return allowed.map((resource) => resource.result);
        },
      },
    },
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          return handleOperation(state, {
            model,
            operation,
            args,
            // The hook only adds a `where` clause to the arguments Prisma passed in.
            query: (next) => query(next as typeof args),
          });
        },
      },
    },
  });
}
