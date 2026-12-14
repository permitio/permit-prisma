import { attempt, createPermitClient } from "#lib/client.ts";

/*
 * ABAC: the record's attributes and the user's attributes decide. In Permit, the
 * `medical_record` resource has a `department` attribute, users have a `department` attribute,
 * and a condition set lets a `doctor` read records of their own department. The extension sends
 * the `where` clause's fields (here `department`) as the resource's attributes.
 */

const prisma = createPermitClient({ enableAutomaticChecks: true });
const doctor = { key: "doctor@example.com", attributes: { department: "cardiology" } };

await prisma.$permit.withUser(doctor, async () => {
  await attempt("read a cardiology record", () =>
    prisma.medicalRecord.findFirst({ where: { id: "rec-1", department: "cardiology" } }),
  );
  await attempt("read an oncology record", () =>
    prisma.medicalRecord.findFirst({ where: { id: "rec-2", department: "oncology" } }),
  );
});

await prisma.$disconnect();
