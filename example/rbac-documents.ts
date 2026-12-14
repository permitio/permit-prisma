import { attempt, createPermitClient } from "#lib/client.ts";

/*
 * RBAC: the user's role in the tenant decides each operation. In Permit, the `document`
 * resource has the actions create, read, update and delete; `admin` may do all of them and
 * `viewer` may only read.
 */

const prisma = createPermitClient({ enableAutomaticChecks: true });

for (const user of ["admin@example.com", "viewer@example.com"]) {
  console.log(`\n${user}`);
  const db = prisma.$forUser(user);
  await attempt("read documents", () => db.document.findMany());
  await attempt("create a document", () =>
    db.document.create({ data: { id: `doc-${user}`, title: "Draft", ownerId: user } }),
  );
  await attempt("delete it", () => db.document.delete({ where: { id: `doc-${user}` } }));
}

await prisma.$disconnect();
