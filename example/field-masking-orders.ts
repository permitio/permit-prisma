import { createPermitClient } from "#lib/client.ts";

/*
 * Field masking: every user may read orders, but only some see what they cost. In Permit:
 *
 * - `order` has the actions read, read_price and read_discount; `line_item` has read and
 *   read_cost.
 * - `sales` may read orders, line items and prices. `finance` may also read discounts and
 *   costs. `support` may only read orders and line items.
 *
 * Each query makes one permission lookup for all the records it returns, nested line items
 * included. A masked price or discount comes back as null; a masked cost is left out.
 */

const prisma = createPermitClient({
  enableAutomaticChecks: true,
  fieldMasking: {
    Order: { fields: { price: "read_price", discount: "read_discount" } },
    LineItem: { fields: { unitCost: "read_cost" }, strategy: "omit" },
  },
});

for (const user of ["finance@example.com", "sales@example.com", "support@example.com"]) {
  const orders = await prisma.$permit.withUser(user, () =>
    prisma.order.findMany({ include: { items: true }, orderBy: { id: "asc" } }),
  );
  console.log(`\n${user}:`, JSON.stringify(orders, null, 2));
}

await prisma.$disconnect();
