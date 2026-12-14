import { defineConfig } from "prisma/config";

/*
 * The Prisma CLI's settings for the integration tests: `prisma generate` and `prisma db push`
 * read the schema next to this file and the database from DATABASE_URL.
 */
export default defineConfig({
  schema: "schema.prisma",
  datasource: { url: process.env["DATABASE_URL"] ?? "" },
});
