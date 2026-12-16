import type { DataModelField } from "#src/field-masking.js";
import { readNumbers, toPdpAttributes } from "#src/pdp-values.js";
import type { Attributes } from "#src/permission-models.js";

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

/** A check an operation must pass: an action on a resource of the queried model. */
export interface OperationCheck {
  action: string;
  key?: string;
  attributes?: Attributes;
  /** Set for the check with the values that an update leaves the record with. */
  afterWrite?: true;
}

/** The operations that only add records, whose `data` is all there is to check. */
const CREATE_OPERATIONS = new Set(["create", "createMany", "createManyAndReturn"]);

/** The operations that write values to records that exist. */
const UPDATE_OPERATIONS = new Set(["update", "updateMany", "updateManyAndReturn", "upsert"]);

/** Whether Prisma reads the value as absent: `undefined` or `Prisma.skip`. */
function isAbsent(value: unknown): boolean {
  return Object.prototype.toString.call(value) === "[object Undefined]";
}

/**
 * Whether a value is an object that can hold a filter (`{ gte: 5 }`) or an update
 * (`{ increment: 5 }`), and not a value itself: a Date, a Decimal, bytes or a Prisma null.
 */
function isWrapper(value: unknown): value is Record<string, unknown> {
  return (
    Object.prototype.toString.call(value) === "[object Object]" &&
    !("_getNamespace" in (value as object))
  );
}

/**
 * Reads the value that an entry of a query gives its field. `{ equals: x }` in `where` and
 * `{ set: x }` in `data` give it x if they say nothing else: with `mode: "insensitive"`, other
 * values match too. In a Json field, an object in `data` is the value itself.
 *
 * @returns The value in a `value` property, or `undefined` if the entry gives none.
 */
function valueOf(
  { type }: DataModelField,
  entry: unknown,
  clause: "where" | "data",
): { value: unknown } | undefined {
  if (!isWrapper(entry) || (type === "Json" && clause === "data")) {
    return { value: entry };
  }
  const value = entry[clause === "where" ? "equals" : "set"];
  if (Object.keys(entry).length !== 1 || isAbsent(value)) {
    return undefined;
  }
  const isJsonObject = type === "Json" && Object.getPrototypeOf(value) === Object.prototype;
  return isWrapper(value) && !isJsonObject ? undefined : { value };
}

/**
 * Reads the values that a clause of a query gives the fields of its records. Filters, relations,
 * composite types, `AND`, `OR`, `NOT` and compound keys give no field a value, so they are left
 * out.
 */
function valuesOf(
  fields: readonly DataModelField[],
  clause: "where" | "data",
  entries: unknown,
): Attributes {
  const values: Attributes = {};
  if (!isWrapper(entries)) {
    return values;
  }
  for (const field of fields) {
    const entry = entries[field.name];
    if (field.kind !== "object" && !isAbsent(entry)) {
      const known = valueOf(field, entry, clause);
      if (known !== undefined) {
        values[field.name] = readNumbers(field.name, field.type, known.value);
      }
    }
  }
  return values;
}

/**
 * Reads the values that an update leaves its records with: those in `data`, and those in `where`
 * that `data` doesn't write. A field whose new value isn't in the query, as with
 * `{ increment: 5 }`, is left out. Writing a relation writes its foreign key, which Prisma's data
 * model doesn't name, so then only `id` is taken from `where`.
 */
function valuesAfter(
  fields: readonly DataModelField[],
  where: Attributes,
  data: unknown,
): Attributes {
  if (!isWrapper(data)) {
    return where;
  }
  const written = valuesOf(fields, "data", data);
  const writesRelation = fields.some(
    ({ name, kind }) => kind === "object" && !isAbsent(data[name]),
  );
  const values: Attributes = {};
  for (const { name } of fields) {
    const isWritten = !isAbsent(data[name]);
    const source = isWritten ? written : where;
    const isKnown = isWritten || name === "id" || !writesRelation;
    if (isKnown && Object.hasOwn(source, name)) {
      values[name] = source[name];
    }
  }
  return values;
}

/** Whether the PDP gets the same values for both. */
function isSame(some: Attributes, other: Attributes): boolean {
  return JSON.stringify(toPdpAttributes(some)) === JSON.stringify(toPdpAttributes(other));
}

/** The check of an action on the record, or the records, with these values. */
function checkOf(action: string, attributes: Attributes, hasKey: boolean): OperationCheck {
  const check: OperationCheck = { action };
  const { id } = attributes;
  if (hasKey && (typeof id === "string" || typeof id === "number" || typeof id === "bigint")) {
    check.key = String(id);
  }
  if (Object.keys(attributes).length > 0) {
    check.attributes = attributes;
  }
  return check;
}

/**
 * Lists the checks that an operation must pass, all of them.
 *
 * A create is checked with the values it writes. Any other operation is checked with the values
 * that `where` gives the records it touches, and `id` is the key: it is the one field that
 * resource sync names an instance by. An update that changes these values is checked with the new
 * ones too. An `upsert` is checked as an update and as a create.
 *
 * @param operation - The Prisma operation, such as `findMany` or `create`.
 * @param args - The query's arguments.
 * @param fields - The fields of the queried model.
 */
export function checksOf(
  operation: string,
  args: QueryArgs,
  fields: readonly DataModelField[],
): OperationCheck[] {
  const action = mapOperationToAction(operation);
  if (CREATE_OPERATIONS.has(operation)) {
    return [checkOf(action, valuesOf(fields, "data", args.data), false)];
  }
  const isUpsert = operation === "upsert";
  const where = valuesOf(fields, "where", args.where);
  const checks = [checkOf(action, where, true)];
  if (UPDATE_OPERATIONS.has(operation)) {
    const after = valuesAfter(fields, where, isUpsert ? args["update"] : args.data);
    if (!isSame(where, after)) {
      checks.push({ ...checkOf(action, after, true), afterWrite: true });
    }
  }
  if (isUpsert) {
    checks.push(...checksOf("create", { data: args["create"] }, fields));
  }
  return checks;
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
