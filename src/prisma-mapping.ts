import type { Attributes } from "#src/permission-models.js";

/** A resource as a query names it: a type, and a key and attributes if known. */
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
 * Reads the key of the one record a query targets from its `where` clause.
 *
 * @param where - The query's `where` clause.
 * @returns `where.id` if it is a value, else `undefined`: no other field is the key that sync
 * gives a resource instance, and a filter on `id` can match several records.
 */
export function getResourceId(where: unknown): string | undefined {
  const id = isRecord(where) ? where["id"] : undefined;
  return typeof id === "string" || typeof id === "number" || typeof id === "bigint"
    ? String(id)
    : undefined;
}

/** The operations that only add records, whose `data` is all there is to check. */
const CREATE_OPERATIONS = new Set(["create", "createMany", "createManyAndReturn"]);

/**
 * Whether an entry of `where` is a value its records have, such as a string or a Date. A filter
 * (`{ lt: 5 }`, `OR`, a relation) is an object or a list, which the PDP orders above every number,
 * so `amount >= 1000` would hold for `{ amount: { lt: 5 } }`.
 */
function isValue(value: unknown): boolean {
  return !["[object Object]", "[object Array]"].includes(Object.prototype.toString.call(value));
}

/** A whole number as `String()` writes it, so `01`, `1e3` and `1.0` are keys of no record. */
const WHOLE_NUMBER = /^(?:0|-?[1-9]\d*)$/u;

/**
 * Converts the keys of resource instances to values of the model's `id` field.
 *
 * @param keys - The keys of the resource instances.
 * @param idType - The Prisma type of the `id` field, such as `Int`.
 * @returns Numbers for `Int`, bigints for `BigInt`, else the keys as they are. A key that is no
 * 32-bit `Int` or 64-bit `BigInt` is left out: no record has it, and the database refuses it.
 */
export function toRecordIds(
  keys: string[],
  idType: string | undefined,
): (string | number | bigint)[] {
  if (idType !== "Int" && idType !== "BigInt") {
    return keys;
  }
  const bits = idType === "Int" ? 32 : 64;
  return keys
    .filter((key) => WHOLE_NUMBER.test(key))
    .map(BigInt)
    .filter((id) => BigInt.asIntN(bits, id) === id)
    .map((id) => (idType === "Int" ? Number(id) : id));
}

/**
 * Reads the attributes a check sends with the resource: those of the records the query touches.
 * An update's `data` is not one of them. It says what the caller wants to write, so a check
 * with it would pass on records the policy keeps from the user.
 *
 * @param operation - The Prisma operation, such as `findMany` or `create`.
 * @param args - The query's arguments.
 * @returns A copy of `data` for a create, else the values in `where`; empty if there are none.
 */
export function extractAttributes(operation: string, args?: QueryArgs): Attributes {
  if (CREATE_OPERATIONS.has(operation)) {
    return isRecord(args?.data) ? { ...args.data } : {};
  }
  const where = isRecord(args?.where) ? args.where : {};
  return Object.fromEntries(Object.entries(where).filter(([, value]) => isValue(value)));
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
