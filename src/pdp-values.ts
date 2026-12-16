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

function toPdpValue(name: string, value: unknown): unknown {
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
    throw new PermitError(
      `The attribute "${name}" is a Decimal with the value ${digits}, which JSON has no number ` +
        "for, so it can't be sent to Permit.",
    );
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
 * A BigInt or Decimal is a number with all its digits, not a string: the PDP orders every string
 * above every number, so `amount >= 1000` would hold for the string "5". Bytes are base64, and
 * Prisma's null values are `null`. The numbers NaN and Infinity, which a Float field can hold but
 * JSON can't, are left out, so no comparison with them holds.
 *
 * @throws PermitError for a Decimal that is NaN or infinite, which no Decimal field can hold.
 */
export function toPdpAttributes(attributes: Attributes): Attributes {
  return Object.fromEntries(
    Object.entries(attributes).map(([name, value]) => [name, toPdpValue(name, value)]),
  );
}
