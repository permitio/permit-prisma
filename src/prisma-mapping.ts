import type { Attributes } from "#src/permission-models.js";

/** A resource as the extension sends it to the PDP: a type, and a key and attributes if known. */
export interface ResourceObject {
  type: string;
  key?: string;
  attributes?: Attributes;
}

/** The parts of a Prisma operation's arguments the extension reads. */
export interface QueryArgs {
  [argument: string]: unknown;
  where?: unknown;
  data?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Maps a Prisma operation to the Permit action it is checked as.
 *
 * Reads map to `read`, `upsert` to `update`; an operation with no mapping is its own action.
 *
 * @param operation - The Prisma operation, such as `findMany` or `create`.
 * @returns The Permit action, such as `read` or `create`.
 */
export function mapOperationToAction(operation: string): string {
  switch (operation) {
    case "findUnique":
    case "findUniqueOrThrow":
    case "findFirst":
    case "findFirstOrThrow":
    case "findMany": {
      return "read";
    }
    case "create":
    case "createMany": {
      return "create";
    }
    case "update":
    case "updateMany":
    case "upsert": {
      return "update";
    }
    case "delete":
    case "deleteMany": {
      return "delete";
    }
    default: {
      return operation;
    }
  }
}

/**
 * Maps a Prisma model to its Permit resource type.
 *
 * @param model - The Prisma model name, such as `BlogPost`.
 * @param mapping - Model names mapped to resource types; a model it lists gets that type.
 * @returns The resource type: from `mapping`, or the model name in snake case (`blog_post`).
 */
export function mapModelToResourceType(model: string, mapping?: Record<string, string>): string {
  const mapped = mapping?.[model];
  if (mapped !== undefined) {
    return mapped;
  }
  return model.replaceAll(/(?<lower>[a-z])(?<upper>[A-Z])/gu, "$<lower>_$<upper>").toLowerCase();
}

/**
 * Reads the key of the record a query targets from its `where` clause.
 *
 * @param where - The query's `where` clause.
 * @returns `where.id`, else the first scalar value in `where`, else `undefined`.
 */
export function getResourceId(where: unknown): string | undefined {
  if (!isRecord(where)) {
    return undefined;
  }
  const values = where["id"] === undefined ? Object.values(where) : [where["id"]];
  for (const value of values) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
      return String(value);
    }
  }
  return undefined;
}

/** The operations that only add records, whose `data` is all there is to check. */
const CREATE_OPERATIONS = new Set(["create", "createMany", "createManyAndReturn"]);

/**
 * Reads the attributes a check sends with the resource: those of the records the query touches.
 * An update's `data` is not one of them. It says what the caller wants to write, so a check
 * with it would pass on records the policy keeps from the user.
 *
 * @param operation - The Prisma operation, such as `findMany` or `create`.
 * @param args - The query's arguments.
 * @returns A copy of `data` for a create, else of `where`; empty if that is missing or a list.
 */
export function extractAttributes(operation: string, args?: QueryArgs): Attributes {
  const source = CREATE_OPERATIONS.has(operation) ? args?.data : args?.where;
  return isRecord(source) ? { ...source } : {};
}

/**
 * Builds the resource a query is checked against.
 *
 * @param resourceType - The Permit resource type.
 * @param operation - The Prisma operation, such as `findMany` or `create`.
 * @param args - The query's arguments, which give the key and the attributes.
 * @returns The resource, with a key and attributes when the arguments have them.
 */
export function createResourceObject(
  resourceType: string,
  operation: string,
  args: QueryArgs | undefined,
): ResourceObject {
  const key = getResourceId(args?.where);
  const attributes = extractAttributes(operation, args);
  const resource: ResourceObject = { type: resourceType };
  if (key !== undefined) {
    resource.key = key;
  }
  if (Object.keys(attributes).length > 0) {
    resource.attributes = attributes;
  }
  return resource;
}

/**
 * Reads the key of the record a `create`, `update` or `delete` returned, to sync it to Permit.
 *
 * @param result - What the query returned.
 * @param operation - The Prisma operation.
 * @returns The record's `id` as a string, or `null` for other operations or a record with no id.
 */
export function getResourceIdForSync(result: unknown, operation: string): string | null {
  if (operation !== "create" && operation !== "update" && operation !== "delete") {
    return null;
  }
  const record = Array.isArray(result) ? (result[0] as unknown) : result;
  if (!isRecord(record)) {
    return null;
  }
  const { id } = record;
  if (typeof id === "string" || typeof id === "number" || typeof id === "bigint") {
    return id === "" || id === 0 ? null : String(id);
  }
  return null;
}
