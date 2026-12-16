import { PrismaPg } from "@prisma/adapter-pg";
import createPermitClientExtension from "@permitio/permit-prisma";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaClient } from "#integration/generated/client.ts";
import { startStubPdp } from "#integration/stub-pdp.ts";
import type { StubPdp } from "#integration/stub-pdp.ts";

// Data filtering against PostgreSQL, whose columns refuse a value of another type than the id's.

const databaseUrl = process.env["DATABASE_URL"];
if (databaseUrl === undefined) {
  throw new Error(
    "DATABASE_URL is not set. Start PostgreSQL and run `npm run test:integration` " +
      "(CONTRIBUTING.md, Integration tests).",
  );
}

const bigId = 9_007_199_254_740_993n;
const uuids = ["0b8f2f0e-4a51-4c0e-9d55-0f2f4d1c9a11", "5d0c7a52-93a1-4b0e-8a56-6b2f7a0f3c22"];

function readable(type: string, keys: string[]) {
  return Object.fromEntries(
    keys.map((key) => [`${type}:${key}`, { permissions: [`${type}:read`] }]),
  );
}

const permissions = {
  // Besides one id of each model: keys that are ids of no order or account.
  reader: {
    ...readable("order", ["1", "02", "2:draft", "2147483648", "finance"]),
    ...readable("account", [String(bigId), "02", "2:draft", "9223372036854775808", "finance"]),
    ...readable("document", uuids.slice(0, 1)),
    ...readable("folder", ["1"]),
  },
  stray: { ...readable("order", ["finance"]), ...readable("account", ["finance"]) },
  role: { "__tenant:default": { permissions: ["order:read", "account:read"] } },
};

const base = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
let pdp: StubPdp;
let prisma: ReturnType<typeof extend>;

function extend(pdpUrl: string) {
  return base.$extends(
    createPermitClientExtension({
      permitConfig: { token: "integration-test", pdp: pdpUrl, apiUrl: pdpUrl },
      enableAutomaticChecks: true,
      enableDataFiltering: true,
    }),
  );
}

describe("data filtering against PostgreSQL", () => {
  beforeAll(async () => {
    pdp = await startStubPdp(permissions, []);
    prisma = extend(pdp.url);
    await base.lineItem.deleteMany();
    await base.order.deleteMany();
    await base.customer.deleteMany();
    await base.account.deleteMany();
    await base.document.deleteMany();
    await base.folder.deleteMany();
    await base.customer.create({ data: { id: 1, name: "Northwind", creditLimit: 5000 } });
    await base.order.createMany({
      data: [1, 2].map((id) => ({
        id,
        number: `SO-${id}`,
        price: 1,
        discount: 0,
        customerId: 1,
      })),
    });
    await base.account.createMany({ data: [2n, bigId].map((id) => ({ id, balance: 5n })) });
    await base.document.createMany({ data: uuids.map((id) => ({ id })) });
    await base.folder.createMany({ data: ["1", "01", "2"].map((id) => ({ id })) });
  });

  afterAll(async () => {
    await base.$disconnect();
    await pdp.close();
  });

  it("returns the allowed records of a model with an Int id", async () => {
    const db = prisma.$forUser("reader");

    await expect(db.order.findMany({ select: { id: true } })).resolves.toStrictEqual([{ id: 1 }]);
    await expect(db.order.findMany({ where: { number: "SO-2" } })).resolves.toStrictEqual([]);
  });

  it("returns the allowed records of a model with a BigInt id", async () => {
    const accounts = await prisma.$forUser("reader").account.findMany({ select: { id: true } });

    expect(accounts).toStrictEqual([{ id: bigId }]);
  });

  it("returns the allowed records of a model with a UUID id", async () => {
    const documents = await prisma.$forUser("reader").document.findMany();

    expect(documents).toStrictEqual([{ id: uuids[0] }]);
  });

  it("returns the allowed records of a model with a String id that looks like a number", async () => {
    const folders = await prisma.$forUser("reader").folder.findMany();

    expect(folders).toStrictEqual([{ id: "1" }]);
  });

  it.each(["stray", "role", "nobody"])(
    "returns no records to the user %s, who has no permission on one",
    async (user) => {
      const db = prisma.$forUser(user);

      await expect(db.order.findMany()).resolves.toStrictEqual([]);
      await expect(db.account.findMany()).resolves.toStrictEqual([]);
    },
  );
});
