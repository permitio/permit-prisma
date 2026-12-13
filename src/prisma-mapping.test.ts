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

  it("falls back to the first scalar value", () => {
    expect(getResourceId({ owner: { id: 1 }, slug: "doc-1" })).toBe("doc-1");
  });

  it("returns undefined for an id filter that is not a value", () => {
    expect(getResourceId({ id: { in: ["1", "2"] } })).toBeUndefined();
  });

  it.each([undefined, null, "id", []])("returns undefined for %j", (where) => {
    expect(getResourceId(where)).toBeUndefined();
  });
});

describe(extractAttributes, () => {
  it("copies data on writes", () => {
    const data = { title: "Doc", confidential: true };
    const attributes = extractAttributes({ data, where: { id: "1" } });

    expect(attributes).toStrictEqual(data);
    expect(attributes).not.toBe(data);
  });

  it("copies where when there is no data", () => {
    expect(extractAttributes({ where: { status: "active" } })).toStrictEqual({ status: "active" });
  });

  it("returns an empty object without data or where", () => {
    expect(extractAttributes()).toStrictEqual({});
    expect(extractAttributes({ data: [{ title: "a" }] })).toStrictEqual({});
  });
});

describe(createResourceObject, () => {
  it("carries the key and the attributes", () => {
    expect(createResourceObject("document", { where: { id: "1", owner: "u1" } })).toStrictEqual({
      type: "document",
      key: "1",
      attributes: { id: "1", owner: "u1" },
    });
  });

  it("is the type alone when the arguments give nothing", () => {
    expect(createResourceObject("document", {})).toStrictEqual({ type: "document" });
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
