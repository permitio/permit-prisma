import { createDatabase } from "#lib/client.ts";

// Fills the example tables. It runs without the Permit extension and replaces any earlier rows.

const database = createDatabase();

await database.lineItem.deleteMany();
await database.order.deleteMany();
await database.customer.deleteMany();
await database.file.deleteMany();
await database.folder.deleteMany();
await database.medicalRecord.deleteMany();
await database.document.deleteMany();

await database.document.createMany({
  data: [
    { id: "doc-1", title: "Quarterly plan", ownerId: "admin@example.com" },
    { id: "doc-2", title: "Onboarding notes", ownerId: "viewer@example.com" },
  ],
});
await database.medicalRecord.createMany({
  data: [
    { id: "rec-1", patient: "P-100", department: "cardiology", diagnosis: "Arrhythmia" },
    { id: "rec-2", patient: "P-200", department: "oncology", diagnosis: "Lymphoma" },
  ],
});
await database.folder.createMany({
  data: [
    { id: "finance", name: "Finance" },
    { id: "engineering", name: "Engineering" },
  ],
});
await database.file.createMany({
  data: [
    { id: "budget", name: "budget.xlsx", folderId: "finance" },
    { id: "design", name: "design.md", folderId: "engineering" },
  ],
});
await database.customer.create({ data: { id: 1, name: "Northwind" } });
await database.order.createMany({
  data: [
    { id: 1, number: "SO-1001", price: 1200, discount: 100, customerId: 1 },
    { id: 2, number: "SO-1002", price: 800, discount: 50, customerId: 1 },
  ],
});
await database.lineItem.createMany({
  data: [
    { id: 11, sku: "WIDGET", unitCost: 300, orderId: 1 },
    { id: 21, sku: "GADGET", unitCost: 250, orderId: 2 },
  ],
});

await database.$disconnect();
console.log("Seeded the example tables.");
