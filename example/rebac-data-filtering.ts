import { createPermitClient } from "#lib/client.ts";

/*
 * ReBAC data filtering: `findMany` returns only the rows the user has a role on. In Permit, the
 * `folder` resource has a `viewer` role that grants read; `alice@example.com` is a viewer of
 * the folder instance `folder:finance` only. `withUser` runs every query its callback starts
 * as the user; the other examples use a `$forUser` client instead.
 */

const prisma = createPermitClient({ enableAutomaticChecks: true, enableDataFiltering: true });

const folders = await prisma.$permit.withUser("alice@example.com", () =>
  prisma.folder.findMany({ include: { files: true } }),
);
console.log("Folders alice@example.com can read:", JSON.stringify(folders, null, 2));

await prisma.$disconnect();
