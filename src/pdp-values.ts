import type { Attributes } from "#src/permission-models.js";

/** Makes `JSON.stringify` write a number with all its digits. TypeScript's library lacks it. */
const { rawJSON } = JSON as JSON & { rawJSON(text: string): unknown };

function toPdpValue(value: unknown): unknown {
  if (typeof value === "bigint") {
    return rawJSON(String(value));
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toPdpValue(item)).filter((item) => item !== undefined);
  }
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("base64");
  }
  // Prisma.skip, then Prisma.DbNull and Prisma.JsonNull: JSON would write each of them as {}.
  if ("ifUndefined" in value) {
    return undefined;
  }
  if ("_getNamespace" in value) {
    return null;
  }
  if ("toJSON" in value && typeof value.toJSON === "function") {
    return toPdpValue(value.toJSON());
  }
  return toPdpAttributes({ ...value });
}

/**
 * Converts attributes to values that JSON holds and the PDP compares correctly.
 *
 * A BigInt is a number with all its digits, not a string: the PDP orders every string above every
 * number, so `amount >= 1000` would hold for the string "5". Bytes are base64, and Prisma's null
 * values are `null`. NaN and the infinities, which JSON has no number for, are left out, so no
 * comparison with them holds.
 */
export function toPdpAttributes(attributes: Attributes): Attributes {
  return Object.fromEntries(
    Object.entries(attributes).map(([name, value]) => [name, toPdpValue(value)]),
  );
}
