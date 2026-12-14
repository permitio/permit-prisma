import { PrismaPg } from "@prisma/adapter-pg";
import createPermitClientExtension from "@permitio/permit-prisma";
import type { PermitExtensionConfig } from "@permitio/permit-prisma";

import { PrismaClient } from "#generated/client.ts";

/**
 * Reads a required environment variable.
 *
 * @throws Error naming the variable when it is not set.
 */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set. README.md lists the variables the examples read.`);
  }
  return value;
}

/** A Prisma Client for DATABASE_URL, without the Permit extension. */
export function createDatabase(): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: requireEnv("DATABASE_URL") }),
  });
}

/**
 * A Prisma Client extended with Permit: PERMIT_API_KEY authenticates, PERMIT_PDP_URL (default
 * http://localhost:7766) is the PDP that decides.
 */
export function createPermitClient(options: Omit<PermitExtensionConfig, "permitConfig">) {
  return createDatabase().$extends(
    createPermitClientExtension({
      permitConfig: {
        token: requireEnv("PERMIT_API_KEY"),
        pdp: process.env["PERMIT_PDP_URL"] ?? "http://localhost:7766",
      },
      ...options,
    }),
  );
}

/** Prints a step's outcome, or the reason the extension refused it. */
export async function attempt(label: string, step: () => Promise<unknown>): Promise<void> {
  try {
    const result = await step();
    console.log(`${label}: allowed`, JSON.stringify(result));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.log(`${label}: refused (${reason})`);
  }
}
