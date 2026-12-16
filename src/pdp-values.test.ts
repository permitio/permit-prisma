import { describe, expect, it } from "vitest";

import { toPdpAttributes } from "#src/pdp-values.js";

class Address {
  readonly zip = 10_115n;
}

const ownValues = { text: "5", ratio: 1.5, open: true, note: null };

describe(toPdpAttributes, () => {
  it.each([
    ["a BigInt", 5n, "5"],
    ["a negative BigInt", -5n, "-5"],
    ["a BigInt a double can't hold", 9_223_372_036_854_775_807n, "9223372036854775807"],
    ["a Date", new Date(0), '"1970-01-01T00:00:00.000Z"'],
    ["bytes", new Uint8Array([1, 2, 255]), '"AQL/"'],
    ["part of a buffer", new Uint8Array([9, 1, 2, 255, 9]).subarray(1, 4), '"AQL/"'],
    ["a Node.js Buffer", Buffer.from([1, 2, 255]), '"AQL/"'],
    ["a Prisma null", { _getNamespace: () => "NullTypes" }, "null"],
    ["a list", [1n, [2n], { id: 3n }], '[1,[2],{"id":3}]'],
    ["a list without its NaN", [1n, Number.NaN], "[1]"],
    ["a filter", { in: [1n, 2n], gte: 5n }, '{"in":[1,2],"gte":5}'],
    ["a class instance", new Address(), '{"zip":10115}'],
    ["JSON's own values", ownValues, JSON.stringify(ownValues)],
  ])("sends %s", (_name, value, json) => {
    expect(JSON.stringify(toPdpAttributes({ value }))).toBe(`{"value":${json}}`);
  });

  it.each([
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["undefined", undefined],
    ["Prisma.skip", { ifUndefined: (value: unknown) => value }],
  ])("leaves out %s", (_name, value) => {
    expect(JSON.stringify(toPdpAttributes({ value, id: 1 }))).toBe('{"id":1}');
  });

  it("leaves the values it is given as they were", () => {
    const attributes = { id: 1n, tags: [2n], nested: { at: new Date(0) } };
    toPdpAttributes(attributes);

    expect(attributes).toStrictEqual({ id: 1n, tags: [2n], nested: { at: new Date(0) } });
  });
});
