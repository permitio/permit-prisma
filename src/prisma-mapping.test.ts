import { describe, expect, it } from "vitest";

import {
  createResourceObject,
  extractAttributes,
  getResourceId,
  getResourceIdForSync,
  mapModelToResourceType,
  mapOperationToAction,
} from "#src/prisma-mapping.js";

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

describe(getResourceId, () => {
  it("reads where.id", () => {
    expect(getResourceId({ id: 7, name: "x" })).toBe("7");
  });

  it("reads a BigInt id", () => {
    expect(getResourceId({ id: 9_007_199_254_740_993n })).toBe("9007199254740993");
  });

  it.each([
    ["another field", { postId: 5 }],
    ["an id that Prisma ignores", { id: undefined, postId: 5 }],
    ["an id filter", { id: { in: ["1", "2"] }, postId: 5 }],
    ["an id that the query excludes", { NOT: { id: 5 }, postId: 5 }],
    ["one id of several", { OR: [{ id: 5 }, { id: 6 }] }],
    ["a related record's id", { post: { id: 5 } }],
  ])("returns undefined for %s", (_name, where) => {
    expect(getResourceId(where)).toBeUndefined();
  });

  it.each([undefined, null, "id", []])("returns undefined for %j", (where) => {
    expect(getResourceId(where)).toBeUndefined();
  });
});

describe(extractAttributes, () => {
  it.each(["create", "createMany", "createManyAndReturn"])("copies the data of a %s", (create) => {
    const data = { title: "Doc", confidential: true };
    const attributes = extractAttributes(create, { data });

    expect(attributes).toStrictEqual(data);
    expect(attributes).not.toBe(data);
  });

  it.each(["update", "updateMany", "updateManyAndReturn", "delete", "findMany", "someday"])(
    "copies the where of a %s, and no value of its data",
    (operation) => {
      const args = { where: { status: "active" }, data: { status: "closed", title: "Doc" } };

      expect(extractAttributes(operation, args)).toStrictEqual({ status: "active" });
    },
  );

  it("leaves out the filters of where, which are no values of its records", () => {
    const openedAt = new Date(0);
    const seal = new Uint8Array([1]);
    const where = {
      status: "active",
      ownerId: null,
      openedAt,
      seal,
      amount: { lt: 5 },
      department: { not: "oncology" },
      owner: { id: 1 },
      OR: [{ status: "closed" }],
      NOT: { status: "closed" },
    };

    expect(extractAttributes("findMany", { where })).toStrictEqual({
      status: "active",
      ownerId: null,
      openedAt,
      seal,
    });
  });

  it("keeps the objects and lists of a create", () => {
    const data = { tags: ["a"], address: { zip: "1" } };

    expect(extractAttributes("create", { data })).toStrictEqual(data);
  });

  it("returns an empty object without data or where", () => {
    expect(extractAttributes("findMany")).toStrictEqual({});
    expect(extractAttributes("update", { data: { title: "a" } })).toStrictEqual({});
    expect(extractAttributes("createMany", { data: [{ title: "a" }] })).toStrictEqual({});
  });
});

describe(createResourceObject, () => {
  it("carries the key and the attributes", () => {
    expect(
      createResourceObject("document", "findFirst", { where: { id: "1", owner: "u1" } }),
    ).toStrictEqual({
      type: "document",
      key: "1",
      attributes: { id: "1", owner: "u1" },
    });
  });

  it("is the type alone when the arguments give nothing", () => {
    expect(createResourceObject("document", "findFirst", {})).toStrictEqual({ type: "document" });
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
