import { describe, expect, it } from "vitest";

import { PermitError } from "#src/errors.js";
import type { DataModelField } from "#src/field-masking.js";
import { toPdpAttributes } from "#src/pdp-values.js";
import {
  checksOf,
  getResourceIdForSync,
  mapModelToResourceType,
  mapOperationToAction,
} from "#src/prisma-mapping.js";
import type { QueryArgs } from "#src/prisma-mapping.js";

describe(mapOperationToAction, () => {
  it.each([
    ["findUnique", "read"],
    ["findUniqueOrThrow", "read"],
    ["findFirst", "read"],
    ["findFirstOrThrow", "read"],
    ["findMany", "read"],
    ["create", "create"],
    ["createMany", "create"],
    ["update", "update"],
    ["updateMany", "update"],
    ["upsert", "update"],
    ["delete", "delete"],
    ["deleteMany", "delete"],
  ])("maps %s to %s", (operation, action) => {
    expect(mapOperationToAction(operation)).toBe(action);
  });

  it("passes an operation it does not know through as the action", () => {
    expect(mapOperationToAction("aggregate")).toBe("aggregate");
  });
});

describe(mapModelToResourceType, () => {
  it("snake-cases the model name", () => {
    expect(mapModelToResourceType("BlogPost")).toBe("blog_post");
    expect(mapModelToResourceType("Document")).toBe("document");
  });

  it("uses the mapping for a model it lists", () => {
    expect(mapModelToResourceType("User", { User: "customer" })).toBe("customer");
  });

  it("snake-cases a model the mapping does not list", () => {
    expect(mapModelToResourceType("UserProfile", { User: "customer" })).toBe("user_profile");
  });
});

const fields: DataModelField[] = [
  { name: "id", kind: "scalar", type: "Int" },
  { name: "department", kind: "scalar", type: "String" },
  { name: "status", kind: "enum", type: "Status" },
  { name: "price", kind: "scalar", type: "Decimal" },
  { name: "views", kind: "scalar", type: "BigInt" },
  { name: "tags", kind: "scalar", type: "String" },
  { name: "openedAt", kind: "scalar", type: "DateTime" },
  { name: "seal", kind: "scalar", type: "Bytes" },
  { name: "notes", kind: "scalar", type: "Json" },
  { name: "ownerId", kind: "scalar", type: "Int" },
  { name: "owner", kind: "object", type: "User" },
];

/** A reference to another field, which Prisma accepts in a filter. */
class FieldReference {
  readonly modelName = "Document";
  readonly name = "department";
}

const prismaNull = { _getNamespace: () => "NullTypes" };

function attributes(operation: string, args: QueryArgs) {
  return checksOf(operation, args, fields)[0]?.attributes;
}

describe(checksOf, () => {
  it.each([
    ["findUnique", "read"],
    ["findMany", "read"],
    ["update", "update"],
    ["deleteMany", "delete"],
    ["count", "count"],
  ])("checks a %s as %s of the record in where", (operation, action) => {
    const where = { id: 1, department: "cardiology" };

    expect(checksOf(operation, { where }, fields)).toStrictEqual([
      { action, key: "1", attributes: where },
    ]);
  });

  it.each(["create", "createMany", "createManyAndReturn"])(
    "checks a %s with its data, and no key",
    (operation) => {
      const data = { id: 1, department: "cardiology" };
      const [check, ...rest] = checksOf(operation, { data }, fields);

      expect(check).toMatchObject({ attributes: data });
      expect(check).not.toHaveProperty("key");
      expect(rest).toStrictEqual([]);
    },
  );

  it.each([
    ["update", "update"],
    ["updateMany", "update"],
    ["updateManyAndReturn", "updateManyAndReturn"],
  ])("checks an %s as %s of the record before and after the write", (operation, action) => {
    const where = { id: 1, department: "cardiology", status: "draft" };
    const data = { status: "published", price: 5 };

    expect(checksOf(operation, { where, data }, fields)).toStrictEqual([
      { action, key: "1", attributes: where },
      {
        action,
        key: "1",
        attributes: { id: 1, department: "cardiology", status: "published", price: 5 },
        afterWrite: true,
      },
    ]);
  });

  it("checks an upsert as an update before and after the write, and as a create", () => {
    const args = {
      where: { id: 1 },
      update: { status: { set: "published" } },
      create: { id: 1, department: "cardiology" },
    };

    expect(checksOf("upsert", args, fields)).toStrictEqual([
      { action: "update", key: "1", attributes: { id: 1 } },
      { action: "update", key: "1", attributes: { id: 1, status: "published" }, afterWrite: true },
      { action: "create", attributes: { id: 1, department: "cardiology" } },
    ]);
  });

  it.each([
    ["no data", undefined],
    ["empty data", {}],
    ["undefined, which Prisma ignores", { department: undefined }],
    ["the values in where", { department: "cardiology", price: { set: 5 } }],
    ["an unknown value of a field that where doesn't name", { views: { increment: 1 } }],
  ])("checks an update once if it writes %s", (_name, data) => {
    const where = { id: 1, department: "cardiology", price: "5" };

    expect(checksOf("update", { where, data }, fields)).toHaveLength(1);
    expect(checksOf("upsert", { where, update: data }, fields)).toHaveLength(2);
  });

  it.each([
    ["a number it computes", { price: { multiply: 2 } }, { id: 1, department: "cardiology" }],
    ["null", { price: null }, { id: 1, department: "cardiology", price: null }],
    ["a related record", { owner: { connect: { id: 2 } } }, { id: 1 }],
    ["a list of related records", { owner: { set: [{ id: 2 }] } }, { id: 1 }],
    [
      "a related record and a value",
      { owner: { connect: { id: 2 } }, department: "oncology" },
      { id: 1, department: "oncology" },
    ],
  ])("checks the values that are known after an update writes %s", (_name, data, after) => {
    const where = { id: 1, department: "cardiology", price: 5 };

    expect(checksOf("update", { where, data }, fields)[1]).toStrictEqual({
      action: "update",
      key: "1",
      attributes: after,
      afterWrite: true,
    });
  });

  it("checks an update of the id with the new id as the key, if it is known", () => {
    const where = { id: 1, department: "cardiology" };
    const after = { action: "update", afterWrite: true };

    expect(checksOf("update", { where, data: { id: { set: 2 } } }, fields)[1]).toStrictEqual({
      ...after,
      key: "2",
      attributes: { id: 2, department: "cardiology" },
    });
    expect(checksOf("update", { where, data: { id: { increment: 1 } } }, fields)[1]).toStrictEqual({
      ...after,
      attributes: { department: "cardiology" },
    });
  });

  it.each([
    ["no arguments", "findMany", {}],
    ["no data", "create", {}],
    ["a list of records", "createMany", { data: [{ department: "cardiology" }] }],
    ["an empty where", "deleteMany", { where: {} }],
    ["undefined, which Prisma ignores", "findMany", { where: { department: undefined } }],
  ])("sends no attributes for %s", (_name, operation, args) => {
    expect(checksOf(operation, args, fields)).toStrictEqual([
      { action: expect.any(String) as string },
    ]);
  });

  it.each([
    ["a number", 7, "7"],
    ["a string", "a", "a"],
    ["a BigInt", 9_007_199_254_740_993n, "9007199254740993"],
    ["an equals filter", { equals: 7 }, "7"],
  ])("takes the key from where.id when it is %s", (_name, id, key) => {
    expect(checksOf("findFirst", { where: { id } }, fields)[0]?.key).toBe(key);
  });

  it.each([
    ["another field", { ownerId: 5 }],
    ["an id that Prisma ignores", { id: undefined, ownerId: 5 }],
    ["an id filter", { id: { in: [1, 2] }, ownerId: 5 }],
    ["an id that the query excludes", { NOT: { id: 5 } }],
    ["one id of several", { OR: [{ id: 5 }, { id: 6 }] }],
    ["a related record's id", { owner: { id: 5 } }],
  ])("gives no key for %s", (_name, where) => {
    expect(checksOf("findFirst", { where }, fields)[0]).not.toHaveProperty("key");
  });

  it("sends the values that where gives its records", () => {
    const openedAt = new Date(0);
    const seal = new Uint8Array([1]);
    const where = {
      status: "active",
      ownerId: null,
      openedAt,
      seal,
      department: { equals: "cardiology" },
      tags: { equals: ["a"] },
      notes: { equals: { level: 1 } },
    };

    expect(attributes("findMany", { where })).toStrictEqual({
      status: "active",
      ownerId: null,
      openedAt,
      seal,
      department: "cardiology",
      tags: ["a"],
      notes: { level: 1 },
    });
  });

  it.each([
    ["a comparison", { price: { gte: 0 } }],
    ["not", { department: { not: "oncology" } }],
    ["in", { department: { in: ["cardiology"] } }],
    ["a list filter", { tags: { has: "a" } }],
    ["equals without case", { department: { equals: "cardiology", mode: "insensitive" } }],
    ["equals nothing", { department: { equals: undefined } }],
    ["equals another field", { department: { equals: new FieldReference() } }],
    ["a JSON value equal to another field", { notes: { equals: new FieldReference() } }],
    ["a path in a JSON value", { notes: { path: ["level"], equals: 1 } }],
    ["a related record", { owner: { id: 1 } }],
    ["no related record", { owner: null }],
    ["OR", { OR: [{ department: "cardiology" }] }],
    ["AND", { AND: { department: "cardiology" } }],
    ["NOT", { NOT: { department: "cardiology" } }],
    ["a compound key", { department_status: { department: "cardiology", status: "active" } }],
  ])("sends no attribute for %s in where", (_name, where) => {
    expect(attributes("findMany", { where })).toBeUndefined();
  });

  it("sends the values that a create writes", () => {
    const data = {
      department: "cardiology",
      tags: { set: ["a"] },
      notes: { set: 1 },
      owner: { connect: { id: 1 } },
    };

    expect(attributes("create", { data })).toStrictEqual({
      department: "cardiology",
      tags: ["a"],
      notes: { set: 1 },
    });
  });

  it.each([
    ["price", "5", "5"],
    ["price", "-5.25", "-5.25"],
    ["price", "+5", "5"],
    ["price", "005", "5"],
    ["price", ".5", "0.5"],
    ["price", "-.5", "-0.5"],
    ["price", "5.", "5"],
    ["price", "1E-2", "1E-2"],
    ["price", "5.00", "5.00"],
    ["price", "1e+3", "1e+3"],
    ["price", "5_0", "50"],
    ["price", "12345678901234567890.123456789", "12345678901234567890.123456789"],
    ["price", ["5", ["0.1"], 3], "[5,[0.1],3]"],
    ["views", "5", "5"],
    ["views", "-05", "-5"],
    ["views", "+9007199254740993", "9007199254740993"],
    ["department", "5", '"5"'],
    ["notes", "5", '"5"'],
  ])("sends %s given as the string %j as %s", (name, text, json) => {
    const sent = [
      attributes("create", { data: { [name]: text } }),
      attributes("findMany", { where: { [name]: { equals: text } } }),
    ].map((values) => JSON.stringify(toPdpAttributes({ values })));

    const expected = `{"values":{"${name}":${json}}}`;

    expect(sent).toStrictEqual([expected, expected]);
  });

  it.each([
    ["price", "Decimal", "abc"],
    ["price", "Decimal", ""],
    ["price", "Decimal", "."],
    ["price", "Decimal", " 5 "],
    ["price", "Decimal", "0x10"],
    ["price", "Decimal", "1,5"],
    ["price", "Decimal", "NaN"],
    ["views", "BigInt", "0.1"],
    ["views", "BigInt", "1e3"],
    ["views", "BigInt", ""],
  ])("refuses %s, a %s, given as the string %j", (name, type, text) => {
    expect(() => attributes("findMany", { where: { [name]: text } })).toThrow(
      new PermitError(
        `The attribute "${name}" has the value "${text}", which is no ${type}, so it can't be ` +
          "sent to Permit.",
      ),
    );
  });

  it("takes the key from a BigInt id given as a string", () => {
    const bigIntId = [{ name: "id", kind: "scalar", type: "BigInt" }];

    expect(checksOf("findFirst", { where: { id: "+007" } }, bigIntId)[0]?.key).toBe("7");
  });

  it("sends Prisma's null values", () => {
    expect(attributes("create", { data: { notes: prismaNull } })).toStrictEqual({
      notes: prismaNull,
    });
    expect(attributes("findMany", { where: { notes: { equals: prismaNull } } })).toStrictEqual({
      notes: prismaNull,
    });
  });
});

describe(getResourceIdForSync, () => {
  it.each(["create", "update", "delete"])("reads the id a %s returned", (operation) => {
    expect(getResourceIdForSync({ id: 12 }, operation)).toBe("12");
  });

  it("reads the first record of an array", () => {
    expect(getResourceIdForSync([{ id: "a" }, { id: "b" }], "create")).toBe("a");
  });

  it("returns null for other operations", () => {
    expect(getResourceIdForSync({ id: 1 }, "findMany")).toBeNull();
    expect(getResourceIdForSync({ id: 1 }, "upsert")).toBeNull();
  });

  it.each([null, {}, { id: "" }, { id: 0 }, { id: { nested: 1 } }, []])(
    "returns null for %j",
    (result) => {
      expect(getResourceIdForSync(result, "create")).toBeNull();
    },
  );
});
