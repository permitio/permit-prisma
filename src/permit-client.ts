import { Permit } from "permitio";

import type { Action, Attributes, Context, Resource, User } from "#src/permission-models.js";
import type { IPermitClient } from "#src/permit-client-interface.js";
import type { IPermitConfig } from "#src/permit-config.js";
import { PermitError } from "#src/errors.js";
import { logger } from "#src/logger.js";
import { toPdpAttributes } from "#src/pdp-values.js";

export type UserPermissions = Awaited<ReturnType<Permit["getUserPermissions"]>>;
export type ResourceInstance = Awaited<ReturnType<Permit["api"]["resourceInstances"]["create"]>>;

/** A record to filter: the PDP gets its type and id, and no other field. */
export interface FilterableResource {
  type: string;
  id: unknown;
}

function describe(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** The user or resource with the values of its attributes as the PDP gets them. */
function toPdp<T extends { attributes?: Attributes }>(subject: string | T): string | T {
  if (typeof subject === "string" || subject.attributes === undefined) {
    return subject;
  }
  return { ...subject, attributes: toPdpAttributes(subject.attributes) };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function userKey(user: User): string {
  return typeof user === "string" ? user : user.key;
}

export function resourceLabel(resource: Resource): string {
  if (typeof resource === "string") {
    return resource;
  }
  return resource.key === undefined ? resource.type : `${resource.type}:${resource.key}`;
}

/** The Permit SDK, wrapped for the extension: checks, permission lookups and resource sync. */
export class PermitClient implements IPermitClient {
  private readonly permitInstance: Permit;
  private readonly config: IPermitConfig;
  private initialized = false;
  private initializationPromise: Promise<void> | null;

  constructor(config: IPermitConfig) {
    this.config = config;
    this.permitInstance = new Permit({
      token: config.token,
      pdp: config.pdp,
      ...(config.apiUrl === undefined ? {} : { apiUrl: config.apiUrl }),
      ...(config.debug === true ? { log: { level: "debug" } } : {}),
      throwOnError: config.throwOnError === true,
    });
    this.initializationPromise = this.initialize();
  }

  /** Checks that the API key works by listing tenants, once, when the client is built. */
  private async initialize(): Promise<void> {
    try {
      await this.permitInstance.api.tenants.list();
      this.initialized = true;
      this.debug("Permit SDK initialized successfully");
    } catch (error) {
      if (this.config.debug === true) {
        logger.error(`Failed to initialize SDK: ${errorMessage(error)}`);
      }
      this.initialized = false;
    }
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initializationPromise !== null) {
      await this.initializationPromise;
      this.initializationPromise = null;
    }
    if (!this.initialized) {
      if (this.config.throwOnError === true) {
        throw new PermitError("Permit SDK is not properly initialized");
      }
      if (this.config.debug === true) {
        logger.error("[Permit] Operation attempted but SDK is not initialized");
      }
    }
  }

  private debug(message: string): void {
    if (this.config.debug === true) {
      logger.info(message);
    }
  }

  /**
   * Asks the PDP whether a user may perform an action on a resource.
   *
   * @returns The PDP's answer; `false` when the check fails, unless `throwOnError` is set.
   * @throws PermitError when the check fails and `throwOnError` is set, and for an attribute that
   * is a Decimal with no JSON number.
   */
  async check(user: User, action: Action, resource: Resource, context?: Context): Promise<boolean> {
    const pdpUser = toPdp(user);
    const pdpResource = toPdp(resource);
    const pdpContext = context === undefined ? undefined : toPdpAttributes(context);
    try {
      await this.ensureInitialized();
      this.debug(
        `[Permit] Checking permission for user=${describe(pdpUser)}, action=${action}, ` +
          `resource=${describe(pdpResource)}`,
      );
      const allowed = await this.permitInstance.check(pdpUser, action, pdpResource, pdpContext);
      this.debug(`Permission result: ${allowed ? "ALLOWED" : "DENIED"}`);
      return allowed;
    } catch (error) {
      const cause = error instanceof Error ? error : new Error(String(error));
      const message = `Permission check failed: ${cause.message}`;
      if (this.config.debug === true) {
        logger.error(`[Permit] ${message}`);
      }
      if (this.config.throwOnError === true) {
        throw new PermitError(message, { cause });
      }
      return false;
    }
  }

  /**
   * Like {@link check}, but throws when the user may not perform the action.
   *
   * @throws PermitError when the check denies or fails.
   */
  async enforceCheck(
    user: User,
    action: Action,
    resource: Resource,
    context?: Context,
  ): Promise<void> {
    const allowed = await this.check(user, action, resource, context);
    if (!allowed) {
      const who = userKey(user);
      const target = resourceLabel(resource);
      const message = `Permission denied: User ${who} is not allowed to ${action} on ${target}`;
      if (this.config.debug === true) {
        logger.error(`[Permit] ${message}`);
      }
      throw new PermitError(message);
    }
  }

  /**
   * Every permission the PDP grants the user, by resource instance and tenant, narrowed to the
   * given tenants, resource instances (`type:key`) and resource types when they are given.
   *
   * @throws when the PDP lookup fails.
   */
  async getUserPermissions(
    user: string,
    tenants?: string[],
    resources?: string[],
    resourceTypes?: string[],
  ): Promise<UserPermissions> {
    await this.ensureInitialized();
    return this.permitInstance.getUserPermissions(user, tenants, resources, resourceTypes);
  }

  /**
   * Lists the keys of the instances of a resource type the user may perform an action on. An
   * instance key with a colon is left out: `type:key` can't name it.
   *
   * @throws when the PDP lookup fails.
   */
  async getAllowedResourceIds(user: User, resourceType: string, action: Action): Promise<string[]> {
    const permissions = await this.getUserPermissions(userKey(user));
    this.debug(`Fetched permissions for ${userKey(user)}: ${JSON.stringify(permissions)}`);

    const allowedKeys: string[] = [];
    for (const [instance, granted] of Object.entries(permissions)) {
      const [type, key, ...rest] = instance.split(":");
      if (
        type === resourceType &&
        key !== undefined &&
        rest.length === 0 &&
        granted.permissions.includes(`${resourceType}:${action}`)
      ) {
        allowedKeys.push(key);
      }
    }
    return allowedKeys;
  }

  /** Keeps the records the user may perform the action on in the tenant, with one bulk check. */
  async filterObjects<T extends FilterableResource>(
    user: User,
    action: Action,
    resources: T[],
    tenant = "default",
  ): Promise<T[]> {
    await this.ensureInitialized();
    const pdpUser = toPdp(user);
    const checks = resources.map((resource) => ({
      user: pdpUser,
      action,
      resource: { type: resource.type, key: String(resource.id), tenant },
    }));
    const results = await this.permitInstance.bulkCheck(checks);
    return resources.filter((_resource, index) => results[index] === true);
  }

  /** Creates the resource instance in Permit. */
  async syncResourceInstanceCreate(
    resourceType: string,
    resourceKey: string,
    tenant = "default",
    attributes: Attributes = {},
  ): Promise<ResourceInstance> {
    await this.ensureInitialized();
    const instance = `${resourceType}:${resourceKey}`;
    try {
      const result = await this.permitInstance.api.resourceInstances.create({
        resource: resourceType,
        key: resourceKey,
        tenant,
        attributes: toPdpAttributes(attributes),
      });
      this.debug(`Synced resource instance: ${instance} to Permit`);
      return result;
    } catch (error) {
      logger.error(`Failed to sync resource instance ${instance}: ${errorMessage(error)}`);
      throw error;
    }
  }

  /** Replaces the attributes of the resource instance in Permit. */
  async syncResourceInstanceUpdate(
    resourceType: string,
    resourceKey: string,
    attributes: Attributes = {},
  ): Promise<ResourceInstance> {
    await this.ensureInitialized();
    const instance = `${resourceType}:${resourceKey}`;
    try {
      const result = await this.permitInstance.api.resourceInstances.update(instance, {
        attributes: toPdpAttributes(attributes),
      });
      this.debug(`Updated resource instance: ${instance} in Permit`);
      return result;
    } catch (error) {
      logger.error(`Failed to update resource instance ${instance}: ${errorMessage(error)}`);
      throw error;
    }
  }

  /** Deletes the resource instance from Permit. */
  async syncResourceInstanceDelete(resourceType: string, resourceKey: string): Promise<void> {
    await this.ensureInitialized();
    const instance = `${resourceType}:${resourceKey}`;
    try {
      await this.permitInstance.api.resourceInstances.delete(instance);
      this.debug(`Deleted resource instance: ${instance} from Permit`);
    } catch (error) {
      logger.error(`Failed to delete resource instance ${instance}: ${errorMessage(error)}`);
      throw error;
    }
  }

  /** The underlying Permit SDK client. */
  getPermitInstance(): Permit {
    return this.permitInstance;
  }
}
