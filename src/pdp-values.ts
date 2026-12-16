import { PermitError } from "#src/errors.js";
import type { Attributes } from "#src/permission-models.js";

/** Makes `JSON.stringify` write a number with all its digits. TypeScript's library lacks it. */
const { rawJSON, isRawJSON } = JSON as JSON & {
  rawJSON(text: string): unknown;
  isRawJSON(value: unknown): boolean;
};

/** A number in a string as Prisma accepts it for a Decimal, such as `5`, `+.5` or `1e3`. */
const DECIMAL_TEXT =
  /^(?<sign>[+-]?)(?<whole>\d*)\.?(?<fraction>\d*)(?<exponent>(?:e[+-]?\d+)?)$/iu;

/**
 * Reads the number that a string in a Decimal or BigInt field stands for, as Prisma does.
 *
 * @returns The number, which `JSON.stringify` writes with all its digits.
 * @throws PermitError for a string that is no such number. Prisma refuses it too.
 */
function numberFromText(name: string, type: "Decimal" | "BigInt", text: string): unknown {
  if (type === "BigInt" && /^[+-]?\d+$/u.test(text)) {
    return BigInt(text.replace("+", ""));
  }
  const {
    sign,
    whole = "",
    fraction = "",
    exponent = "",
  } = DECIMAL_TEXT.exec(text.replaceAll("_", ""))?.groups ?? {};
  if (type === "BigInt" || (whole === "" && fraction === "")) {
    throw new PermitError(
      `The attribute "${name}" has the value "${text}", which is no ${type}, so it can't be ` +
        "sent to Permit.",
    );
  }
  // JSON allows no plus sign, no leading zeros and no empty part, so `+05.` is written as `5`.
  const minus = sign === "-" ? "-" : "";
  const point = fraction === "" ? "" : ".";
  return rawJSON(`${minus}${BigInt(whole)}${point}${fraction}${exponent}`);
}

/** Replaces strings, also in lists, with numbers if the field's Prisma type is a Decimal or BigInt. */
export function readNumbers(name: string, type: string, value: unknown): unknown {
  if (type !== "Decimal" && type !== "BigInt") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => readNumbers(name, type, item));
  }
  return typeof value === "string" ? numberFromText(name, type, value) : value;
}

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
  if (typeof value !== "object" || value === null || isRawJSON(value)) {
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
