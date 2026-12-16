import { PrismaPg } from "@prisma/adapter-pg";
import createPermitClientExtension, { PermitError } from "@permitio/permit-prisma";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { Prisma, PrismaClient } from "#integration/generated/client.ts";
import { startStubPdp } from "#integration/stub-pdp.ts";
import type { Check, PermissionsByUser, StubPdp } from "#integration/stub-pdp.ts";

// Automatic checks against PostgreSQL: the resource a query is checked as is the one it touches.

const databaseUrl = process.env["DATABASE_URL"];
if (databaseUrl === undefined) {
  throw new Error(
    "DATABASE_URL is not set. Start PostgreSQL and run `npm run test:integration` " +
      "(CONTRIBUTING.md, Integration tests).",
  );
}

/** A number a double can't hold: it would round to ...992. */
const bigId = 9_007_199_254_740_993n;
const cardiologist = { key: "doctor", attributes: { department: "cardiology" } };
const base = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
let pdp: StubPdp;
let prisma: ReturnType<typeof extend>;

function extend(pdpUrl: string, options: { defaultTenant?: string } = {}) {
  return base.$extends(
    createPermitClientExtension({
      permitConfig: { token: "integration-test", pdp: pdpUrl, apiUrl: pdpUrl },
      enableAutomaticChecks: true,
      ...options,
    }),
  );
}

const permissions: PermissionsByUser = {
  member: { "medical_record:1": { permissions: ["medical_record:read"] } },
};

/**
 * Doctors work on the medical records of their own department, a reader has a role on comment 5,
 * an updater may update everything, a member has a role in the tenant acme, an accountant may do
 * everything with accounts, and a clerk with accounts whose balance is at most 100.
 */
function policy({ user, action, resource }: Check): boolean {
  if (user.key === "updater") {
    return action === "update";
  }
  if (resource.type === "account") {
    const balance = resource.attributes?.["balance"];
    return (
      user.key === "accountant" ||
      (user.key === "clerk" && typeof balance === "number" && balance <= 100)
    );
  }
  if (user.key === "member") {
    return resource.tenant === "acme";
  }
  if (resource.type === "comment") {
    return user.key === "reader" && resource.key === "5";
  }
  return (
    resource.type === "medical_record" &&
    resource.attributes?.["department"] === user.attributes?.["department"]
  );
}

describe("automatic checks against PostgreSQL", () => {
  beforeAll(async () => {
    pdp = await startStubPdp(permissions, [], policy);
    prisma = extend(pdp.url);
  });

  beforeEach(async () => {
    await base.account.deleteMany();
    await base.account.create({ data: { id: bigId, balance: 5n } });
    await base.medicalRecord.deleteMany();
    await base.medicalRecord.createMany({
      data: [
        { id: 1, department: "cardiology", content: "heart" },
        { id: 2, department: "oncology", content: "tumor" },
      ],
    });
    pdp.bodies.length = 0;
    pdp.bulkRequests.length = 0;
  });

  afterAll(async () => {
    await base.$disconnect();
    await pdp.close();
  });

  it("refuses an update that only writes the value the policy asks for", async () => {
    const { medicalRecord } = prisma.$forUser(cardiologist);
    const data = { department: "cardiology", content: "changed" };

    await expect(medicalRecord.update({ where: { id: 2 }, data })).rejects.toThrow(PermitError);
    await expect(medicalRecord.updateMany({ data })).rejects.toThrow(PermitError);
    await expect(medicalRecord.updateManyAndReturn({ where: { id: 2 }, data })).rejects.toThrow(
      PermitError,
    );
    await expect(base.medicalRecord.findUnique({ where: { id: 2 } })).resolves.toStrictEqual({
      id: 2,
      department: "oncology",
      content: "tumor",
    });
  });

  it("allows an update whose where has the value, and only on such a record", async () => {
    const { medicalRecord } = prisma.$forUser(cardiologist);
    const department = "cardiology";
    const data = { content: "changed" };

    await expect(
      medicalRecord.update({ where: { id: 1, department }, data }),
    ).resolves.toStrictEqual({ id: 1, department, content: "changed" });
    await expect(
      medicalRecord.updateMany({ where: { id: 2, department }, data }),
    ).resolves.toStrictEqual({ count: 0 });
  });

  it("refuses an update that takes a record out of what the user may update", async () => {
    const { medicalRecord } = prisma.$forUser(cardiologist);
    const department = "cardiology";
    const data = { department: "oncology" };
    const create = { id: 3, department, content: "new" };

    await expect(medicalRecord.update({ where: { id: 1, department }, data })).rejects.toThrow(
      new PermitError(
        "Permission denied: User doctor is not allowed to perform update operation on " +
          "medical_record:1 resource with the values it writes",
      ),
    );
    await expect(medicalRecord.updateMany({ where: { department }, data })).rejects.toThrow(
      PermitError,
    );
    await expect(
      medicalRecord.upsert({ where: { id: 1, department }, update: data, create }),
    ).rejects.toThrow(PermitError);
    await expect(base.medicalRecord.count({ where: { department } })).resolves.toBe(1);
  });

  it("runs an upsert whose values before and after the write are all allowed", async () => {
    const { medicalRecord } = prisma.$forUser(cardiologist);
    const department = "cardiology";
    const create = { id: 3, department, content: "new" };
    const update = { content: "changed" };

    for (const content of ["new", "changed"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- the second upsert updates the record
      const record = await medicalRecord.upsert({ where: { id: 3, department }, update, create });

      expect(record).toStrictEqual({ id: 3, department, content });
    }
  });

  it("checks the balance that an update writes", async () => {
    const { account } = prisma.$forUser("clerk");
    const where = { id: bigId, balance: 5n };

    await expect(account.update({ where, data: { balance: 200n } })).rejects.toThrow(PermitError);
    await expect(account.update({ where, data: { balance: { increment: 1n } } })).rejects.toThrow(
      PermitError,
    );
    await expect(account.update({ where, data: { balance: 6n } })).resolves.toMatchObject({
      balance: 6n,
    });
    expect(pdp.bodies.map((body) => (JSON.parse(body) as Check).resource.attributes)).toMatchObject(
      [{ balance: 5 }, { balance: 200 }, { balance: 5 }, {}, { balance: 5 }, { balance: 6 }],
    );
  });

  it("reads the value of an equals filter, and no value from any other filter", async () => {
    const { medicalRecord } = prisma.$forUser(cardiologist);
    const equals = "cardiology";

    await expect(
      medicalRecord.findMany({ where: { id: { equals: 1 }, department: { equals } } }),
    ).resolves.toHaveLength(1);
    await expect(
      medicalRecord.findMany({ where: { department: { equals, mode: "insensitive" } } }),
    ).rejects.toThrow(PermitError);
    await expect(
      medicalRecord.findMany({ where: { department: { in: ["cardiology", "oncology"] } } }),
    ).rejects.toThrow(PermitError);
    await expect(
      medicalRecord.findMany({
        where: { department: { equals: base.medicalRecord.fields.department } },
      }),
    ).rejects.toThrow(PermitError);
    expect(pdp.bodies.map((body) => (JSON.parse(body) as Check).resource)).toMatchObject([
      { key: "1", attributes: { id: 1, department: "cardiology" } },
      { type: "medical_record", tenant: "default" },
      { type: "medical_record", tenant: "default" },
      { type: "medical_record", tenant: "default" },
    ]);
  });

  it("does not take another value of where for the record's key", async () => {
    await base.comment.deleteMany();
    await base.comment.createMany({
      data: [
        { id: 5, postId: 1, text: "mine" },
        { id: 6, postId: 5, text: "not mine" },
      ],
    });
    const { comment } = prisma.$forUser("reader");

    await expect(comment.findMany({ where: { postId: 5 } })).rejects.toThrow(PermitError);
    await expect(comment.deleteMany({ where: { postId: 5 } })).rejects.toThrow(PermitError);
    await expect(comment.findMany({ where: { id: 5 } })).resolves.toStrictEqual([
      { id: 5, postId: 1, text: "mine" },
    ]);
    await expect(base.comment.count()).resolves.toBe(2);
  });

  it("refuses an upsert, which can create, to a user who may only update", async () => {
    const { medicalRecord } = prisma.$forUser("updater");
    const update = { content: "changed" };
    const create = { id: 3, department: "oncology", content: "new" };

    await expect(medicalRecord.update({ where: { id: 1 }, data: update })).resolves.toBeDefined();
    await expect(medicalRecord.upsert({ where: { id: 3 }, update, create })).rejects.toThrow(
      PermitError,
    );
    await expect(base.medicalRecord.count()).resolves.toBe(2);
  });

  it("checks in the default tenant of the extension", async () => {
    const acme = extend(pdp.url, { defaultTenant: "acme" }).$forUser("member");
    const other = extend(pdp.url, { defaultTenant: "other" }).$forUser("member");
    const records = await acme.medicalRecord.findMany({ orderBy: { id: "asc" } });

    expect(records).toHaveLength(2);
    await expect(
      acme.$permit.filterQueryResults("read", "medical_record", records),
    ).resolves.toStrictEqual([records[0]]);
    expect(pdp.bulkRequests[0]?.map(({ resource }) => resource)).toStrictEqual([
      { type: "medical_record", key: "1", tenant: "acme" },
      { type: "medical_record", key: "2", tenant: "acme" },
    ]);
    await expect(other.medicalRecord.findMany()).rejects.toThrow(PermitError);
    await expect(prisma.$forUser("member").medicalRecord.findMany()).rejects.toThrow(PermitError);
  });

  it("checks a query by BigInt id, then runs it", async () => {
    const { account } = prisma.$forUser("accountant");
    const select = { id: true, balance: true };
    const found = await account.findUnique({ where: { id: bigId }, select });
    const filtered = await account.findMany({
      where: { id: { in: [bigId] }, balance: { gte: 5n } },
      select,
    });

    expect(found).toStrictEqual({ id: bigId, balance: 5n });
    expect(filtered).toStrictEqual([found]);
    expect(pdp.bodies).toStrictEqual([
      '{"user":{"key":"accountant"},"action":"read","resource":{"type":"account",' +
        '"key":"9007199254740993","attributes":{"id":9007199254740993},"tenant":"default"},' +
        '"context":{}}',
      '{"user":{"key":"accountant"},"action":"read","resource":{"type":"account",' +
        '"tenant":"default"},"context":{}}',
    ]);
  });

  it("does not run a query by BigInt id that the PDP denies", async () => {
    const { account } = prisma.$forUser("reader");

    await expect(account.findUnique({ where: { id: bigId } })).rejects.toThrow(PermitError);
    await expect(account.delete({ where: { id: bigId } })).rejects.toThrow(PermitError);
    await expect(base.account.count()).resolves.toBe(1);
    expect(pdp.bodies).toHaveLength(2);
  });

  it("sends each value Prisma accepts as one the PDP can compare, and stores it", async () => {
    const data = {
      id: 2n,
      balance: 9_223_372_036_854_775_807n,
      limit: new Prisma.Decimal("1200.50"),
      tiers: [new Prisma.Decimal("0.1")],
      rate: 1.5,
      seal: new Uint8Array([1, 2, 255]),
      openedAt: new Date(0),
      notes: Prisma.DbNull,
    };
    const account = await prisma.$forUser("accountant").account.create({ data });

    expect(pdp.bodies).toStrictEqual([
      '{"user":{"key":"accountant"},"action":"create","resource":{"type":"account","attributes":{' +
        '"id":2,"balance":9223372036854775807,"limit":1200.5,"tiers":[0.1],"rate":1.5,"seal":"AQL/",' +
        '"openedAt":"1970-01-01T00:00:00.000Z","notes":null},"tenant":"default"},"context":{}}',
    ]);
    expect(account).toStrictEqual({ ...data, notes: null });
  });

  it("sends a string in a Decimal or BigInt field as the number Prisma stores", async () => {
    const { account } = prisma.$forUser("accountant");
    const data = { id: "+2", balance: "005", limit: ".50", tiers: { set: ["1e3", "1_000.5"] } };
    const stored = await account.create({ data: data as never });
    const found = await account.findMany({
      where: { id: "02" as never, balance: { equals: "5" as never }, limit: { equals: "0.5" } },
    });

    expect(found).toStrictEqual([stored]);
    expect(stored).toMatchObject({
      id: 2n,
      balance: 5n,
      limit: new Prisma.Decimal("0.5"),
      tiers: [new Prisma.Decimal(1000), new Prisma.Decimal("1000.5")],
    });
    expect(pdp.bodies).toStrictEqual([
      '{"user":{"key":"accountant"},"action":"create","resource":{"type":"account",' +
        '"attributes":{"id":2,"balance":5,"limit":0.50,"tiers":[1e3,1000.5]},' +
        '"tenant":"default"},"context":{}}',
      '{"user":{"key":"accountant"},"action":"read","resource":{"type":"account","key":"2",' +
        '"attributes":{"id":2,"balance":5,"limit":0.5},"tenant":"default"},"context":{}}',
    ]);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "refuses a Decimal or Float that is %s, which has no JSON number, and sends nothing",
    async (value) => {
      const { account } = prisma.$forUser("accountant");
      const data = { id: 2n, balance: 5n };
      const error = (field: string) =>
        new PermitError(
          `The attribute "${field}" has the value ${value}, which JSON has no number for, so it ` +
            "can't be sent to Permit.",
        );

      await expect(
        account.create({ data: { ...data, limit: new Prisma.Decimal(value) } }),
      ).rejects.toThrow(error("limit"));
      await expect(account.create({ data: { ...data, rate: value } })).rejects.toThrow(
        error("rate"),
      );
      await expect(account.findMany({ where: { rate: value } })).rejects.toThrow(error("rate"));
      await expect(base.account.count()).resolves.toBe(1);
      expect(pdp.bodies).toStrictEqual([]);
    },
  );

  it("sends the same exact numbers in checks, bulk checks and synced instances", async () => {
    const { client } = prisma.$permit;
    const limit = new Prisma.Decimal("12345678901234567890.123456789");
    const attributes = { balance: bigId, limit, limits: { range: [1n, { max: bigId, limit }] } };
    const sent =
      '"attributes":{"balance":9007199254740993,"limit":12345678901234567890.123456789,' +
      '"limits":{"range":[1,{"max":9007199254740993,"limit":12345678901234567890.123456789}]}}';
    const user = { key: "accountant", attributes };
    await client.check(user, "read", { type: "account", attributes }, attributes);
    await client.filterObjects(user, "read", [{ type: "account", id: bigId }]);
    await client.syncResourceInstanceCreate("account", "1", "default", attributes);
    await client.syncResourceInstanceUpdate("account", "1", attributes);

    expect(pdp.bodies).toStrictEqual([
      `{"user":{"key":"accountant",${sent}},"action":"read",` +
        `"resource":{"type":"account",${sent},"tenant":"default"},` +
        `"context":${sent.slice('"attributes":'.length)}}`,
      `[{"user":{"key":"accountant",${sent}},"action":"read",` +
        '"resource":{"type":"account","key":"9007199254740993","tenant":"default"},"context":{}}]',
      `{"resource":"account","key":"1","tenant":"default",${sent}}`,
      `{${sent}}`,
    ]);
  });
});
