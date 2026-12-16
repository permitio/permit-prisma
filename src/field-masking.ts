import type { UserPermissions } from "#src/permit-client.js";

/** How a field the user may not read leaves the result. */
export type FieldMaskingStrategy = "mask" | "omit";

/** The masked fields of one Prisma model. */
export interface ModelFieldMasking {
  /** Each masked field and the Permit action that allows reading it: `{ price: "read_price" }`. */
  fields: Record<string, string>;
  /** `"mask"` (the default) replaces the value with `maskValue`; `"omit"` removes the field. */
  strategy?: FieldMaskingStrategy;
  /** What a masked field holds with the `"mask"` strategy. Defaults to `null`. */
  maskValue?: unknown;
}

/** The masked fields of each Prisma model, by model name. */
export type FieldMaskingConfig = Record<string, ModelFieldMasking>;

/** A field of Prisma's runtime data model: `kind` is `"object"` for a relation. */
export interface DataModelField {
  name: string;
  kind: string;
  type: string;
}

/** The part of Prisma's runtime data model that checks, filtering and masking read. */
export interface DataModel {
  models: Record<string, { fields: readonly DataModelField[] }>;
}

/** The operations whose result is records of the queried model. */
export const RECORD_OPERATIONS: ReadonlySet<string> = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "create",
  "createManyAndReturn",
  "update",
  "updateManyAndReturn",
  "upsert",
  "delete",
]);

/** The operations whose result is computed from field values rather than records. */
export const AGGREGATE_OPERATIONS: ReadonlySet<string> = new Set(["aggregate", "groupBy", "count"]);

/** What masking needs to walk a result: the config, the data model and the resource types. */
export interface MaskingContext {
  config: FieldMaskingConfig;
  dataModel: DataModel;
  resourceType: (model: string) => string;
}

/** The resource instances in a result whose masked fields need a permission. */
export interface MaskedInstances {
  resourceTypes: Set<string>;
  resourceKeys: Set<string>;
}

/** Decides whether the user may read a field of one record. */
export type FieldDecision = (
  resourceType: string,
  id: string | undefined,
  action: string,
) => boolean;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads Prisma's runtime data model from a client.
 *
 * @throws Error when the client has none, which checks, filtering and masking can't work without.
 */
export function readDataModel(client: unknown): DataModel {
  const dataModel = isRecord(client) ? client["_runtimeDataModel"] : undefined;
  if (!isRecord(dataModel) || !isRecord(dataModel["models"])) {
    throw new Error(
      "enableAutomaticChecks and fieldMasking need Prisma's runtime data model, which this " +
        "Prisma Client does not expose. Use @prisma/client 6 or 7.",
    );
  }
  return dataModel as unknown as DataModel;
}

/**
 * Checks that every masked model and field exists and that each field is a scalar, so a typo
 * fails when the extension is built instead of leaving a field unmasked.
 *
 * @throws Error naming the first model or field that does not fit.
 */
export function validateFieldMasking(config: FieldMaskingConfig, dataModel: DataModel): void {
  for (const [model, rule] of Object.entries(config)) {
    const definition = dataModel.models[model];
    if (definition === undefined) {
      throw new Error(`fieldMasking: the Prisma schema has no model named "${model}".`);
    }
    if (Object.keys(rule.fields).length === 0) {
      throw new Error(`fieldMasking.${model}: "fields" names no field to mask.`);
    }
    for (const [field, action] of Object.entries(rule.fields)) {
      const fieldDefinition = definition.fields.find((candidate) => candidate.name === field);
      if (fieldDefinition === undefined) {
        throw new Error(`fieldMasking.${model}: model ${model} has no field named "${field}".`);
      }
      if (fieldDefinition.kind === "object") {
        throw new Error(
          `fieldMasking.${model}: "${field}" is a relation; only scalar fields can be masked.`,
        );
      }
      if (action.length === 0) {
        throw new Error(`fieldMasking.${model}.fields.${field}: the action is empty.`);
      }
    }
  }
}

function relationFields(dataModel: DataModel, model: string): DataModelField[] {
  return dataModel.models[model]?.fields.filter((field) => field.kind === "object") ?? [];
}

function recordId(record: Record<string, unknown>): string | undefined {
  const { id } = record;
  if (typeof id === "string" || typeof id === "number" || typeof id === "bigint") {
    return String(id);
  }
  return undefined;
}

function visitRecords(
  value: unknown,
  model: string,
  context: MaskingContext,
  visit: (record: Record<string, unknown>, model: string) => void,
): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      visitRecords(item, model, context, visit);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  visit(value, model);
  for (const relation of relationFields(context.dataModel, model)) {
    visitRecords(value[relation.name], relation.type, context, visit);
  }
}

/**
 * Lists the resource instances, in the result and its nested relations, of every model with
 * masked fields that are present in the result.
 */
export function collectMaskedInstances(
  result: unknown,
  model: string,
  context: MaskingContext,
): MaskedInstances {
  const instances: MaskedInstances = { resourceTypes: new Set(), resourceKeys: new Set() };
  visitRecords(result, model, context, (record, recordModel) => {
    const rule = context.config[recordModel];
    if (rule === undefined || !Object.keys(rule.fields).some((field) => field in record)) {
      return;
    }
    const resourceType = context.resourceType(recordModel);
    instances.resourceTypes.add(resourceType);
    const id = recordId(record);
    if (id !== undefined) {
      instances.resourceKeys.add(`${resourceType}:${id}`);
    }
  });
  return instances;
}

function maskRecord(
  record: Record<string, unknown>,
  model: string,
  context: MaskingContext,
  decide: FieldDecision,
): Record<string, unknown> {
  const masked: Record<string, unknown> = { ...record };
  const rule = context.config[model];
  if (rule !== undefined) {
    const resourceType = context.resourceType(model);
    const id = recordId(record);
    for (const [field, action] of Object.entries(rule.fields)) {
      if (field in masked && !decide(resourceType, id, action)) {
        if (rule.strategy === "omit") {
          delete masked[field];
        } else {
          masked[field] = rule.maskValue ?? null;
        }
      }
    }
  }
  for (const relation of relationFields(context.dataModel, model)) {
    if (relation.name in masked) {
      masked[relation.name] = maskValue(masked[relation.name], relation.type, context, decide);
    }
  }
  return masked;
}

function maskValue(
  value: unknown,
  model: string,
  context: MaskingContext,
  decide: FieldDecision,
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => maskValue(item, model, context, decide));
  }
  return isRecord(value) ? maskRecord(value, model, context, decide) : value;
}

/**
 * Returns a copy of a query result, nested relations included, in which every masked field the
 * user may not read is replaced or removed. The original result is left as it was.
 */
export function maskResult(
  result: unknown,
  model: string,
  context: MaskingContext,
  decide: FieldDecision,
): unknown {
  return maskValue(result, model, context, decide);
}

/**
 * Decides field access from one `getUserPermissions` result: the user may read a field when a
 * role in the tenant grants the action on the resource type, or a permission on that record
 * does. With no permissions (no user, or the PDP lookup failed) every field is masked.
 */
export function decideFromPermissions(
  permissions: UserPermissions | undefined,
  tenant: string,
): FieldDecision {
  if (permissions === undefined) {
    return () => false;
  }
  const tenantPermissions = permissions[`__tenant:${tenant}`]?.permissions ?? [];
  return (resourceType, id, action) => {
    const permission = `${resourceType}:${action}`;
    if (tenantPermissions.includes(permission)) {
      return true;
    }
    if (id === undefined) {
      return false;
    }
    return permissions[`${resourceType}:${id}`]?.permissions.includes(permission) === true;
  };
}

function collectKeys(value: unknown, keys: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string") {
        keys.add(item);
      } else {
        collectKeys(item, keys);
      }
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    keys.add(key);
    collectKeys(nested, keys);
  }
}

/**
 * The masked fields an aggregate, groupBy or count query reads, in its aggregations (`_sum`,
 * `_avg`, `_min`, `_max`, `_count`, `select`), `by`, `having` and `orderBy`. Its `where` filter
 * is not counted, the same as for the record queries.
 */
export function aggregatedMaskedFields(
  args: Record<string, unknown>,
  rule: ModelFieldMasking,
): string[] {
  const keys = new Set<string>();
  for (const [argument, value] of Object.entries(args)) {
    if (argument === "by" && typeof value === "string") {
      keys.add(value);
    } else if (argument !== "where") {
      collectKeys(value, keys);
    }
  }
  return Object.keys(rule.fields).filter((field) => keys.has(field));
}
