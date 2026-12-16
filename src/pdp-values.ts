import { PermitError } from "#src/errors.js";
import type { Attributes } from "#src/permission-models.js";

/** Makes `JSON.stringify` write a number with all its digits. TypeScript's library lacks it. */
const { rawJSON } = JSON as JSON & { rawJSON(text: string): unknown };

/**
 * Prisma's Decimal, which its JSON form writes as a string. Its `d` is the list of its digits, or
 * null for NaN and the infinities.
 */
function isDecimal(value: object): value is { toFixed(): string } {
  return "d" in value && "toFixed" in value && typeof value.toFixed === "function";
}

function noJsonNumber(name: string, value: string): PermitError {
  return new PermitError(
    `The attribute "${name}" has the value ${value}, which JSON has no number for, so it can't ` +
      "be sent to Permit.",
  );
}

function toPdpValue(name: string, value: unknown): unknown {
  if (typeof value === "bigint") {
    return rawJSON(String(value));
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw noJsonNumber(name, String(value));
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toPdpValue(name, item)).filter((item) => item !== undefined);
  }
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("base64");
  }
  if (isDecimal(value)) {
    // oxlint-disable-next-line unicorn/require-number-to-fixed-digits-argument -- a Decimal's toFixed() keeps every digit, and an argument would round it
    const digits = value.toFixed();
    if (/^-?\d/u.test(digits)) {
      return rawJSON(digits);
    }
    throw noJsonNumber(name, digits);
  }
  // Prisma.skip, then Prisma.DbNull and Prisma.JsonNull: JSON would write each of them as {}.
  if ("ifUndefined" in value) {
    return undefined;
  }
  if ("_getNamespace" in value) {
    return null;
  }
  if ("toJSON" in value && typeof value.toJSON === "function") {
    return toPdpValue(name, value.toJSON());
  }
  return toPdpAttributes({ ...value });
}

/**
 * Converts attributes to values that JSON holds and the PDP compares correctly.
 *
 * A BigInt or Decimal is a number with all its digits. Bytes are base64, and Prisma's null values
 * are `null`.
 *
 * @throws PermitError for a number that is NaN or infinite, which JSON can't hold.
 */
export function toPdpAttributes(attributes: Attributes): Attributes {
  return Object.fromEntries(
    Object.entries(attributes).map(([name, value]) => [name, toPdpValue(name, value)]),
  );
}
