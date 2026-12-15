import { PrismaPg } from "@prisma/adapter-pg";
import createPermitClientExtension, { PermitError } from "@permitio/permit-prisma";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PrismaClient } from "#integration/generated/client.ts";
import { startStubPdp } from "#integration/stub-pdp.ts";
import type { StubPdp } from "#integration/stub-pdp.ts";

// Field masking against PostgreSQL, through the built package (dist/), with a stub PDP: a real
// PDP needs a Permit environment and its API key, which these tests do without.

const databaseUrl = process.env["DATABASE_URL"];
if (databaseUrl === undefined) {
  throw new Error(
    "DATABASE_URL is not set. Start PostgreSQL and run `npm run test:integration` " +
      "(CONTRIBUTING.md, Integration tests).",
  );
}

const permissions = {
  manager: {
    "__tenant:default": {
      permissions: ["order:read", "order:read_price", "order:read_discount", "line_item:read_cost"],
    },
  },
  sales: {
    "__tenant:default": { permissions: ["order:read"] },
    "order:1": { permissions: ["order:read_price"] },
  },
};

const base = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
let pdp: StubPdp;
let prisma: ReturnType<typeof extend>;

function extend(pdpUrl: string) {
  return base.$extends(
    createPermitClientExtension({
      permitConfig: { token: "integration-test", pdp: pdpUrl, apiUrl: pdpUrl },
      enableAutomaticChecks: true,
      fieldMasking: {
        Order: { fields: { price: "read_price", discount: "read_discount" } },
        LineItem: { fields: { unitCost: "read_cost" }, strategy: "omit" },
      },
    }),
  );
}

describe("field masking against PostgreSQL", () => {
  beforeAll(async () => {
    pdp = await startStubPdp(permissions, ["pdp-down"]);
    prisma = extend(pdp.url);
  });

  beforeEach(async () => {
    await base.lineItem.deleteMany();
    await base.order.deleteMany();
    await base.customer.deleteMany();
    await base.customer.create({ data: { id: 1, name: "Northwind", creditLimit: 5000 } });
    await base.order.createMany({
      data: [
        { id: 1, number: "SO-1", price: 120, discount: 10, customerId: 1 },
        { id: 2, number: "SO-2", price: 80, discount: 5, customerId: 1 },
      ],
    });
    await base.lineItem.createMany({
      data: [
        { id: 11, sku: "A", unitCost: 40, orderId: 1 },
        { id: 21, sku: "B", unitCost: 30, orderId: 2 },
      ],
    });
    pdp.permissionRequests.length = 0;
    pdp.bulkRequests.length = 0;
  });

  afterAll(async () => {
    await base.$disconnect();
    await pdp.close();
  });

  it("masks each order's fields by the user's permissions, with one lookup", async () => {
    const orders = await prisma.$permit.withUser("sales", () =>
      prisma.order.findMany({ include: { items: true }, orderBy: { id: "asc" } }),
    );

    expect(orders).toStrictEqual([
      {
        id: 1,
        number: "SO-1",
        price: 120,
        discount: null,
        customerId: 1,
        items: [{ id: 11, sku: "A", orderId: 1 }],
      },
      {
        id: 2,
        number: "SO-2",
        price: null,
        discount: null,
        customerId: 1,
        items: [{ id: 21, sku: "B", orderId: 2 }],
      },
    ]);
    expect(pdp.permissionRequests).toStrictEqual([
      {
        user: { key: "sales" },
        tenants: ["default"],
        resources: ["order:1", "line_item:11", "order:2", "line_item:21"],
        resource_types: ["order", "line_item"],
        context: {},
      },
    ]);
  });

  it("leaves every field to a user whose role grants the actions", async () => {
    const order = await prisma
      .$forUser("manager")
      .order.findUnique({ where: { id: 2 }, include: { items: true } });

    expect(order).toStrictEqual({
      id: 2,
      number: "SO-2",
      price: 80,
      discount: 5,
      customerId: 1,
      items: [{ id: 21, sku: "B", unitCost: 30, orderId: 2 }],
    });
  });

  it("masks nested selects under a model without masked fields", async () => {
    const customer = await prisma.$permit.withUser("sales", () =>
      prisma.customer.findFirst({
        select: {
          name: true,
          orders: {
            select: { id: true, price: true, items: { select: { sku: true, unitCost: true } } },
            orderBy: { id: "asc" },
          },
        },
      }),
    );

    expect(customer).toStrictEqual({
      name: "Northwind",
      orders: [
        { id: 1, price: 120, items: [{ sku: "A" }] },
        { id: 2, price: null, items: [{ sku: "B" }] },
      ],
    });
  });

  it("masks the record a write returns", async () => {
    const order = await prisma
      .$forUser("sales")
      .order.update({ where: { id: 2 }, data: { number: "SO-2b" } });

    expect(order).toStrictEqual({
      id: 2,
      number: "SO-2b",
      price: null,
      discount: null,
      customerId: 1,
    });
  });

  it("masks every masked field when the permission lookup fails", async () => {
    const order = await prisma.$permit.withUser("pdp-down", () =>
      prisma.order.findFirst({ where: { id: 1 }, select: { id: true, price: true } }),
    );

    expect(order).toStrictEqual({ id: 1, price: null });
  });

  it.each([
    [
      "$forUser",
      (user: string) =>
        prisma.$forUser(user).order.findUnique({ where: { id: 2 }, select: { price: true } }),
    ],
    [
      "withUser",
      (user: string) =>
        prisma.$permit.withUser(user, () =>
          prisma.order.findUnique({ where: { id: 2 }, select: { price: true } }),
        ),
    ],
  ])("keeps concurrent users' masks apart through %s", async (_api, read) => {
    const [sales, manager] = await Promise.all([read("sales"), read("manager")]);

    expect(sales).toStrictEqual({ price: null });
    expect(manager).toStrictEqual({ price: 80 });
  });

  it("masks as a $forUser client's user inside an enclosing withUser", async () => {
    const order = await prisma.$permit.withUser("manager", () =>
      prisma.$forUser("sales").order.findUnique({ where: { id: 2 }, select: { price: true } }),
    );

    expect(order).toStrictEqual({ price: null });
  });

  it("masks inside a transaction started from a $forUser client", async () => {
    const order = await prisma
      .$forUser("sales")
      .$transaction((tx) => tx.order.findUnique({ where: { id: 2 }, select: { price: true } }));

    expect(order).toStrictEqual({ price: null });
  });

  it("filters records by key, and sends the PDP none of their other fields", async () => {
    const records = [
      { id: 1, number: "SO-1", weight: 5n },
      { id: 2, number: "SO-2", weight: 7n },
    ];
    const allowed = await prisma
      .$forUser("sales")
      .$permit.filterQueryResults("read_price", "order", records);

    expect(allowed).toStrictEqual([records[0]]);
    expect(pdp.bulkRequests).toStrictEqual([
      [1, 2].map((id) => ({
        user: { key: "sales" },
        action: "read_price",
        resource: { type: "order", key: String(id), tenant: "default" },
        context: {},
      })),
    ]);
  });

  it("refuses a query with no user", async () => {
    await expect(prisma.order.findMany()).rejects.toThrow(PermitError);
  });

  it("refuses $forUser on a client extended after the Permit extension", () => {
    const later = prisma.$extends({ name: "later" });

    expect(() => later.$forUser("sales")).toThrow(PermitError);
  });

  it("runs an aggregate over a masked field for a user whose role grants it", async () => {
    const total = await prisma.$permit.withUser("manager", () =>
      prisma.order.aggregate({ _sum: { price: true } }),
    );

    expect(total).toStrictEqual({ _sum: { price: 200 } });
  });

  it("refuses an aggregate over a masked field granted only on records", async () => {
    await expect(
      prisma.$permit.withUser("sales", () => prisma.order.aggregate({ _sum: { price: true } })),
    ).rejects.toThrow(PermitError);
  });
});
