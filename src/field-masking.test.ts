import { describe, expect, it } from "vitest";

import {
  aggregatedMaskedFields,
  collectMaskedInstances,
  decideFromPermissions,
  maskResult,
  readDataModel,
  validateFieldMasking,
} from "#src/field-masking.js";
import type { DataModel, FieldDecision, MaskingContext } from "#src/field-masking.js";
import type { UserPermissions } from "#src/permit-client.js";

const dataModel: DataModel = {
  models: {
    Order: {
      fields: [
        { name: "id", kind: "scalar", type: "Int" },
        { name: "number", kind: "scalar", type: "String" },
        { name: "price", kind: "scalar", type: "Decimal" },
        { name: "discount", kind: "scalar", type: "Int" },
        { name: "customer", kind: "object", type: "Customer" },
        { name: "items", kind: "object", type: "LineItem" },
      ],
    },
    LineItem: {
      fields: [
        { name: "id", kind: "scalar", type: "String" },
        { name: "unitCost", kind: "scalar", type: "Int" },
        { name: "order", kind: "object", type: "Order" },
      ],
    },
    Customer: {
      fields: [
        { name: "id", kind: "scalar", type: "Int" },
        { name: "name", kind: "scalar", type: "String" },
        { name: "orders", kind: "object", type: "Order" },
      ],
    },
  },
};

const context: MaskingContext = {
  config: {
    Order: { fields: { price: "read_price", discount: "read_discount" } },
    LineItem: { fields: { unitCost: "read_cost" }, strategy: "omit" },
  },
  dataModel,
  resourceType: (model) => model.toLowerCase(),
};

const denyAll: FieldDecision = () => false;
const allowAll: FieldDecision = () => true;
const priceOfOrderOne: FieldDecision = (_type, id, action) => `${id}:${action}` === "1:read_price";

describe(readDataModel, () => {
  it("returns the client's runtime data model", () => {
    expect(readDataModel({ _runtimeDataModel: dataModel })).toBe(dataModel);
  });

  it.each([
    ["no data model", {}],
    ["a data model without models", { _runtimeDataModel: {} }],
    ["no client", undefined],
  ])("throws for a client with %s", (_case, client) => {
    expect(() => readDataModel(client)).toThrow(
      "enableAutomaticChecks and fieldMasking need Prisma's runtime data model, which this " +
        "Prisma Client does not expose. Use @prisma/client 6 or 7.",
    );
  });
});

describe(validateFieldMasking, () => {
  it("accepts scalar fields of existing models", () => {
    expect(() => {
      validateFieldMasking(context.config, dataModel);
    }).not.toThrow();
  });

  it.each([
    [
      { Invoice: { fields: { total: "read_total" } } },
      'the Prisma schema has no model named "Invoice"',
    ],
    [{ Order: { fields: {} } }, 'fieldMasking.Order: "fields" names no field to mask.'],
    [{ Order: { fields: { prise: "read_price" } } }, 'model Order has no field named "prise"'],
    [{ Order: { fields: { customer: "read_customer" } } }, '"customer" is a relation'],
    [{ Order: { fields: { price: "" } } }, "fieldMasking.Order.fields.price: the action is empty."],
  ])("rejects %j", (config, message) => {
    expect(() => {
      validateFieldMasking(config, dataModel);
    }).toThrow(message);
  });
});

describe(collectMaskedInstances, () => {
  it("lists the instances of masked models in the result and its relations", () => {
    const result = [
      {
        id: 1,
        price: 10,
        customer: { id: 7, name: "Ada" },
        items: [
          { id: "a", unitCost: 3 },
          { id: "b", unitCost: 4 },
        ],
      },
      { id: 2, discount: 5 },
    ];

    expect(collectMaskedInstances(result, "Order", context)).toStrictEqual({
      resourceTypes: new Set(["order", "lineitem"]),
      resourceKeys: new Set(["order:1", "lineitem:a", "lineitem:b", "order:2"]),
    });
  });

  it("skips records that hold none of the masked fields", () => {
    const result = { id: 1, number: "A-1", customer: { id: 7, name: "Ada" } };

    expect(collectMaskedInstances(result, "Order", context)).toStrictEqual({
      resourceTypes: new Set(),
      resourceKeys: new Set(),
    });
  });

  it("finds masked records under a model without masked fields", () => {
    const result = { id: 7, name: "Ada", orders: [{ id: 3, price: 1 }] };

    expect(collectMaskedInstances(result, "Customer", context).resourceKeys).toStrictEqual(
      new Set(["order:3"]),
    );
  });

  it("counts the type, without a key, for a record selected without its id", () => {
    expect(collectMaskedInstances({ price: 1 }, "Order", context)).toStrictEqual({
      resourceTypes: new Set(["order"]),
      resourceKeys: new Set(),
    });
  });

  it.each([null, undefined, 3, "text"])("finds nothing in %j", (result) => {
    expect(collectMaskedInstances(result, "Order", context).resourceTypes.size).toBe(0);
  });
});

describe(maskResult, () => {
  it("replaces each masked field with null by default", () => {
    expect(
      maskResult({ id: 1, number: "A-1", price: 10, discount: 2 }, "Order", context, denyAll),
    ).toStrictEqual({ id: 1, number: "A-1", price: null, discount: null });
  });

  it("uses the configured mask value", () => {
    const masked: MaskingContext = {
      ...context,
      config: { Order: { fields: { price: "read_price" }, maskValue: "***" } },
    };

    expect(maskResult({ id: 1, price: 10 }, "Order", masked, denyAll)).toStrictEqual({
      id: 1,
      price: "***",
    });
  });

  it("removes the field with the omit strategy", () => {
    expect(maskResult({ id: "a", unitCost: 3 }, "LineItem", context, denyAll)).toStrictEqual({
      id: "a",
    });
  });

  it("masks only the fields the decision denies, per record", () => {
    const result = [
      { id: 1, price: 10, discount: 2 },
      { id: 2, price: 20, discount: 3 },
    ];

    expect(maskResult(result, "Order", context, priceOfOrderOne)).toStrictEqual([
      { id: 1, price: 10, discount: null },
      { id: 2, price: null, discount: null },
    ]);
  });

  it("masks included and nested relations by their own model's rule", () => {
    const result = {
      id: 7,
      name: "Ada",
      orders: [
        { id: 1, price: 10, items: [{ id: "a", unitCost: 3, order: { id: 1, price: 10 } }] },
      ],
    };

    expect(maskResult(result, "Customer", context, denyAll)).toStrictEqual({
      id: 7,
      name: "Ada",
      orders: [{ id: 1, price: null, items: [{ id: "a", order: { id: 1, price: null } }] }],
    });
  });

  it("passes the record's id and resource type to the decision", () => {
    const calls: [string, string | undefined, string][] = [];
    const decide: FieldDecision = (type, id, action) => {
      calls.push([type, id, action]);
      return true;
    };
    maskResult([{ id: 5n, price: 1 }, { price: 2 }], "Order", context, decide);

    expect(calls).toStrictEqual([
      ["order", "5", "read_price"],
      ["order", undefined, "read_price"],
    ]);
  });

  it("leaves the fields the user may read, and the original result, unchanged", () => {
    const original = { id: 1, price: 10, customer: { id: 7, name: "Ada" } };
    const snapshot = structuredClone(original);

    expect(maskResult(original, "Order", context, allowAll)).toStrictEqual(snapshot);

    maskResult(original, "Order", context, denyAll);

    expect(original).toStrictEqual(snapshot);
  });

  it.each([null, undefined, 0])("returns %j as it is", (result) => {
    expect(maskResult(result, "Order", context, denyAll)).toBe(result);
  });
});

describe(decideFromPermissions, () => {
  const permissions = {
    "__tenant:default": { permissions: ["order:read", "order:read_discount"] },
    "__tenant:other": { permissions: ["order:read_price"] },
    "order:1": { permissions: ["order:read_price"] },
  } satisfies UserPermissions;

  it("allows an action a role in the tenant grants on the resource type", () => {
    const decide = decideFromPermissions(permissions, "default");

    expect(decide("order", "9", "read_discount")).toBe(true);
    expect(decide("order", undefined, "read_discount")).toBe(true);
  });

  it("allows an action granted on the record", () => {
    expect(decideFromPermissions(permissions, "default")("order", "1", "read_price")).toBe(true);
  });

  it("denies an action granted only on another record, tenant or type", () => {
    const decide = decideFromPermissions(permissions, "default");

    expect(decide("order", "2", "read_price")).toBe(false);
    expect(decide("order", undefined, "read_price")).toBe(false);
    expect(decide("invoice", "1", "read_price")).toBe(false);
  });

  it("denies everything without permissions", () => {
    expect(decideFromPermissions(undefined, "default")("order", "1", "read")).toBe(false);
  });
});

describe(aggregatedMaskedFields, () => {
  const rule = { fields: { price: "read_price", discount: "read_discount" } };

  it.each([
    [{ _sum: { price: true } }, ["price"]],
    [{ _avg: { discount: true }, _max: { price: true } }, ["price", "discount"]],
    [{ by: ["number", "discount"] }, ["discount"]],
    [{ by: "price" }, ["price"]],
    [{ by: ["number"], having: { price: { _sum: { gt: 10 } } } }, ["price"]],
    [{ by: ["number"], orderBy: [{ _sum: { discount: "desc" } }] }, ["discount"]],
    [{ select: { _all: true, price: true } }, ["price"]],
    [{ _count: true, where: { price: { gt: 1 } } }, []],
    [{ _sum: { number: true } }, []],
  ])("finds the masked fields %j reads", (args, fields) => {
    expect(aggregatedMaskedFields(args, rule)).toStrictEqual(fields);
  });
});
