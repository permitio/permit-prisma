import { PrismaPg } from "@prisma/adapter-pg";
import createPermitClientExtension, { PermitError } from "@permitio/permit-prisma";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PrismaClient } from "#integration/generated/client.ts";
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
 * an updater may update everything, and a member has a role in the tenant acme.
 */
function policy({ user, action, resource }: Check): boolean {
  if (user.key === "updater") {
    return action === "update";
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
    await base.medicalRecord.deleteMany();
    await base.medicalRecord.createMany({
      data: [
        { id: 1, department: "cardiology", content: "heart" },
        { id: 2, department: "oncology", content: "tumor" },
      ],
    });
    pdp.checkBodies.length = 0;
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
});
