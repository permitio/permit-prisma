# Fine-Grained Authorization for Prisma ORM

> [!IMPORTANT]
> **This repository has moved to [permitio/integrations](https://github.com/permitio/integrations/tree/main/permit-prisma).** It is archived and gets no
> more updates. The package is still called `@permitio/permit-prisma`, and new versions are released from the
> `permit-prisma` folder there. Open issues and pull requests in
> [permitio/integrations](https://github.com/permitio/integrations).

Permit Prisma (`@permitio/permit-prisma`) is a Prisma Client extension that integrates Permit.io's fine-grained access control into your database queries. It enables role-based, attribute-based, and relationship-based access checks (RBAC, ABAC, ReBAC) directly through the Prisma Client, securing your application at the data layer. The extension checks each query on a model against the policies you define in Permit.io before the query runs.

The extension implements four capabilities:

- **Direct permission checks**: Check if users are authorized to perform specific actions on resources before executing database operations
- **Permission filtering**: Restrict `findMany` queries to the records a user has a permission on
- **Resource synchronization**: Create, update and delete resource instances in Permit.io as you create, update and delete records
- **Field masking**: Hide the fields a user may not read in the records a query returns

Prisma is a powerful ORM but **does not provide built-in fine-grained authorization controls**. As your application scales, you need stricter control over who can create, read, update, or delete specific data. This extension addresses that gap by enforcing permission checks and filtering data as part of Prisma queries, while maintaining a clean separation between your data access and authorization logic.

## Installation

Install the package (alongside the prisma client package) from npm:

```bash
npm install @permitio/permit-prisma @prisma/client
```

It needs Node.js 22.13 or later, Prisma 6 or 7 and, in a TypeScript project, TypeScript 5.3 or
later. npm installs version 3 of the Permit SDK, `permitio`, with it. The package is ESM; on those
Node.js versions `require("@permitio/permit-prisma")` loads it too. To work on the extension
itself, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Prerequisites

Make sure you have:

- A Permit.io account. Sign up [here](https://app.permit.io) if you do not have one.
- Permit's environment API key for your project (development/production). Find this in the Permit.io dashboard under Environment Settings > API Keys.
- A Policy Decision Point (PDP)
  - You can use Permit's hosted cloud PDP - `https://cloudpdp.api.permit.io`
  - Or run a local PDP container, for example at `http://localhost:7766`. ABAC policies need one: the cloud PDP supports RBAC and ReBAC. Read more on running a Local Policy Check using the PDP [here](https://docs.permit.io/overview/perform-a-local-policy-check/)
- Define your resources, actions, roles and policies in Permit.io's dashboard or via the API before using the extension. At minimum, you'll need to:
  - Create resources matching your Prisma models
  - Define actions (e.g., create, read, update, delete)
  - Create roles and assign permissions

# Usage and Setup

To use the extension, import it and extend your Prisma Client instance:

```ts
// db.ts
import { createPermitClientExtension } from "@permitio/permit-prisma";
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "./generated/prisma/client.js";

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });

export const prisma = new PrismaClient({ adapter }).$extends(
  createPermitClientExtension({
    permitConfig: {
      token: process.env.PERMIT_API_KEY!, // Permit.io environment API key (required)
      pdp: "http://localhost:7766", // PDP address (required)
    },
    enableAutomaticChecks: true, // Check every query
  }),
);
```

This is a Prisma 7 client with the PostgreSQL driver adapter. Keep the `PrismaClient` import and
arguments your project has, and add the `$extends()` call. The examples below import this
`prisma`.

## Configuration Options

`createPermitClientExtension()` takes these options. Only `permitConfig.token` and
`permitConfig.pdp` are required.

| Option                      | Default                  | Description                                                                                                                                                     |
| --------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `permitConfig.token`        | required                 | Your Permit environment API key.                                                                                                                                |
| `permitConfig.pdp`          | required                 | The address of the PDP, for example `http://localhost:7766` or `https://cloudpdp.api.permit.io`.                                                                |
| `permitConfig.apiUrl`       | `https://api.permit.io`  | The address of the Permit API.                                                                                                                                  |
| `permitConfig.debug`        | `false`                  | Logs each query, check and decision.                                                                                                                            |
| `permitConfig.throwOnError` | `false`                  | With `false`, a check that fails counts as denied, and a filtered query returns no records. With `true`, both throw.                                            |
| `enableAutomaticChecks`     | `false`                  | Checks every query on a model, and refuses the ones the user may not run. With `false`, check with `prisma.$permit.check()` or `prisma.$permit.enforceCheck()`. |
| `enableDataFiltering`       | `false`                  | Restricts `findMany()` to the records the user has the `read` permission on. See [Data Filtering](#data-filtering).                                             |
| `enableResourceSync`        | `false`                  | Syncs resource instances to Permit on `create`, `update` and `delete`. See [Resource Sync](#resource-sync).                                                     |
| `enableAttributeSync`       | `false`                  | Does the same as `enableResourceSync`: set either one.                                                                                                          |
| `fieldMasking`              | off                      | Per model, the fields to mask and the Permit action that allows reading each one. See [Field Masking](#field-masking).                                          |
| `defaultTenant`             | `"default"`              | The tenant of automatic checks, `filterQueryResults()`, resource sync and field masking.                                                                        |
| `resourceTypeMapping`       | model name in snake case | Permit resource types by Prisma model name, for example `{ User: "customer", BlogPost: "article" }`.                                                            |
| `excludedModels`            | none                     | Prisma models to leave out of checks, filtering and sync, for example `["Log", "Audit"]`.                                                                       |
| `excludedOperations`        | none                     | Prisma operations to leave out of checks, filtering and sync, for example `["count", "aggregate"]`.                                                             |

`enableDataFiltering`, `enableResourceSync` and `enableAttributeSync` work only with
`enableAutomaticChecks: true`. Field masking works without it.

Options by policy model, next to `enableAutomaticChecks: true`:

- RBAC and ABAC: none.
- ReBAC: `enableResourceSync: true`, and `enableDataFiltering: true` if every user who lists
  records has permissions on the records themselves.

Permit allows an action when any policy model (RBAC, ABAC or ReBAC) grants it.

## Automatic Checks

With `enableAutomaticChecks`, the extension asks the PDP before each query on a model:

| Prisma operations                                                           | Permit action         |
| --------------------------------------------------------------------------- | --------------------- |
| `findUnique`, `findFirst` (and their `OrThrow` forms), `findMany`           | `read`                |
| `create`, `createMany`                                                      | `create`              |
| `update`, `updateMany`                                                      | `update`              |
| `upsert`                                                                    | `update` and `create` |
| `delete`, `deleteMany`                                                      | `delete`              |
| Any other, such as `count`, `aggregate`, `groupBy` or `createManyAndReturn` | the operation name    |

A check describes the records that the query touches:

- **Type:** the model name in snake case (`medical_record`), or its `resourceTypeMapping`.
- **Key:** `where.id`, if it is a value. Any other query, such as one with `where: { postId: 5 }` or
  `where: { id: { in: [1, 2] } }`, is checked on the resource type, not on a record.
- **Attributes:** the values in `where`, such as `department: "cardiology"` or
  `department: { equals: "cardiology" }`. Other filters (`{ gte: 5 }`, `OR`, `NOT`, related records)
  aren't sent. With a key, the PDP also uses the attributes that Permit has for that resource
  instance. A `create` sends the values in its `data` instead.
- **Tenant:** `defaultTenant`. To check in another tenant, call `prisma.$permit.check()` with a
  `tenant` in the resource; without one, it uses the tenant `default`.

An `update`, `updateMany`, `updateManyAndReturn` or `upsert` must be allowed on the record before
the write and after it:

1. The first check sends the values in `where`.
2. If `data` writes other values, a second check sends the values in `where` with those in `data` in
   their place. For an `upsert`, these are the values in `update`.
3. For an `upsert`, a third check asks for the `create` action with the values in `create`.

So if your policy lets authors update drafts only, an author can't publish a draft with an `update`:
the published record isn't a draft. To allow it, let authors update published records too.

The second check leaves out a field whose new value isn't in the query, such as
`views: { increment: 1 }`. If your policy uses the field, write its value: `views: 5` or
`views: { set: 5 }`. If `data` writes a relation, the second check sends only the `id` and the
values in `data`.

The PDP gets a `BigInt` or `Decimal` as a number with all its digits, also if you pass it as a
string, a `Date` as an ISO 8601 string and `Bytes` as base64. A check with a number that is NaN or
infinite throws `PermitError`. The PDP compares decimals of up to 15 digits exactly, and rounds
longer ones.

Automatic checks cover the top-level model of a query. Use `prisma.$permit.check()` for the rest:

- **Related records:** check the records that a query loads with `include` or `select`, or writes
  with a nested write.
- **Raw queries:** check the user's permission before `$queryRaw` or `$executeRaw`.
- **The records in a `createMany` list:** the automatic check covers the `create` action on the
  resource type. If your policy uses the attributes of each record, check each record.

Checks run in `defaultTenant`. To limit a query to the records of one tenant, add your tenant field
to `where`.

A model whose id field isn't named `id` is checked on its resource type only. Data filtering and
resource sync don't work for it.

## Data Filtering

With `enableDataFiltering`, `findMany()` returns only the records the user has the `read`
permission on. The extension asks the PDP for the user's permissions and adds `id: { in: [...] }`
to the query.

- Only permissions on resource instances count, in every tenant. A user whose role is in the
  tenant gets an empty list, even if the role grants `read`.
- A user who may read no record gets an empty list, not an error.
- Other operations, `findFirst` included, get an automatic check instead.
- The model needs an `id` field, of any type, that is the key of its resource instance. An
  instance whose key can't be an `Int` or `BigInt` id of the model, or has a colon, is left out.
  On a `@db.Uuid` id, a key that is not a UUID makes PostgreSQL refuse the query.

To filter records you already have, with roles in the tenant too, use
`filterQueryResults(action, resourceType, records)`. It checks each record's type and id in
`defaultTenant`:

```ts
import { prisma } from "./db.js";

const db = prisma.$forUser("user@example.com");
const documents = await db.document.findMany();
const editable = await db.$permit.filterQueryResults("update", "document", documents);
```

## Resource Sync

With `enableResourceSync`, a `create`, `update` or `delete` is checked before it runs, and the
record's resource instance is created, updated or deleted in Permit after it.

- The instance's key is the record's `id`. If you use `select`, include `id`, or the record isn't
  synced.
- The instance's attributes are the record's field named `attributes`, for example a `Json` field.
  No other field is synced. Put plain numbers in it: Prisma stores a `BigInt` or `Decimal` in a
  `Json` field as text, and text is what is synced.
- `createMany`, `updateMany`, `upsert`, `deleteMany` and nested writes aren't synced.
- Relationships and role assignments aren't synced: create them with the Permit SDK or API.
- If the sync fails, the query throws, but the write has already run. Run it in a transaction to
  roll it back.

## Migrating from 0.0.x to 0.1.0

- **`setUser()` is removed.** Each request sets its own user with `prisma.$forUser(u)` or
  `prisma.$permit.withUser(u, callback)`. In a server, replace `prisma.$permit.setUser(u)` followed
  by queries on `prisma` with queries on `prisma.$forUser(u)`; in a middleware, wrap the rest of
  the request in `prisma.$permit.withUser(u, next)`. In a script, keep a
  `const db = prisma.$forUser(u)` and query through it.
- **A query with no user fails** with `PermitError` when `enableAutomaticChecks` is on, unless
  its model or operation is excluded. Give each query a user, background jobs included.
- **`enableAutoSync` and `accessControlModel` are removed**, and so is the `AccessControlModel`
  export. Replace `enableAutoSync` with `enableResourceSync` or `enableAttributeSync`, and delete
  `accessControlModel`: a check sends the record's key and attributes whenever the query has them,
  and `enableDataFiltering` needs no model setting. TypeScript reports the old options, but
  JavaScript ignores them, so a leftover `enableAutoSync: true` syncs nothing.
- **`enableDataFiltering` filters `findMany` with every policy model.** It keeps only records the
  user has a permission on as resource instances: a user whose role is in the tenant gets an empty
  list, so turn it off if your roles are all there.
- **`filterQueryResults()` returns the records you pass it**, not `{ type, id, attributes }`
  objects made from them.
- **An `update` is checked with the values in `where`, and with the values that it writes.** Put the
  attributes your policy uses in `where`. The PDP must allow the record before and after the write.
  See [Automatic Checks](#automatic-checks).
- **The record's key is `where.id`.** A query without an `id` is checked on the resource type, so the
  user needs a permission on the type.
- **Attributes are values.** Put a value in `where` for each attribute your policy uses, not a filter
  such as `{ amount: { gte: 5 } }`.
- **An `upsert` needs the `create` permission and the `update` permission.**
- **Automatic checks and `filterQueryResults()` use `defaultTenant`.** If you set it, give your users
  their roles in that tenant.
- **A `Decimal` is sent as a number.** Change a policy that compares it with text.
- **A number that is NaN or infinite can't be checked.** The query throws `PermitError`.
- **`enableDataFiltering` works on models with an `Int` or `BigInt` id**, and checks work with
  `BigInt` values.
- **Resource sync takes attributes only from a JSON object** in the field named `attributes`.
- **Resource sync checks before the write.** With `enableResourceSync` or `enableAttributeSync`,
  a `create`, `update` or `delete` is checked before it runs, and synced after it.
- **The extension uses `permitio` 3**, not 2. If your code also uses `permitio`, or the SDK client
  that `prisma.$permit.client.getPermitInstance()` returns, follow the SDK's
  [migration guide](https://github.com/permitio/permit-node/blob/main/MIGRATION.md).
- **A bad token or URL fails at startup.** `createPermitClientExtension()` throws `TypeError` for a
  `token` that is empty or contains whitespace, and for a `pdp` or `apiUrl` that is not an
  `http://` or `https://` URL.
- **Prisma 6 or 7**, and TypeScript 5.3 or later if you use TypeScript.
- **ESM only, Node.js 22.13 or later** (`engines`). `import` works as before. `require()` needs
  Node.js 22.13 or later, which loads ES modules with it; Node.js 20 reached end of life in
  April 2026.
- **Only the package root is exported** (`exports`). Deep imports into `dist/` no longer
  resolve: import from `@permitio/permit-prisma`.
- **`createPermitClientExtension` is also a named export**, next to the default export.

## Field Masking

Field masking hides the fields a user may not read in the records a query returns, while the
rest of each record stays visible. It is off unless you set `fieldMasking`:

```ts
const prisma = new PrismaClient({ adapter }).$extends(
  createPermitClientExtension({
    permitConfig: { token: process.env.PERMIT_API_KEY!, pdp: "http://localhost:7766" },
    enableAutomaticChecks: true,
    fieldMasking: {
      // Model name: { fields: { field: Permit action } }
      Order: { fields: { price: "read_price", discount: "read_discount" } },
      LineItem: { fields: { unitCost: "read_cost" }, strategy: "omit" },
    },
  }),
);

const orders = await prisma
  .$forUser("sales@example.com")
  .order.findMany({ include: { items: true } });
// [{ id: 1, number: "SO-1001", price: 1200, discount: null, items: [{ id: 11, sku: "WIDGET" }] }]
```

Per model:

| Key         | Default  | Description                                                                          |
| ----------- | -------- | ------------------------------------------------------------------------------------ |
| `fields`    | required | Each masked field and the action on the model's resource type that allows reading it |
| `strategy`  | `"mask"` | `"mask"` replaces the value with `maskValue`; `"omit"` removes the field             |
| `maskValue` | `null`   | The value of a masked field with the `"mask"` strategy                               |

A user may read a field when a role in the tenant (`defaultTenant`) grants the action on the
resource type, as in RBAC, or a permission on that record grants it, as with ReBAC instance
roles. Define each action (`read_price`, ...) on the resource in Permit.

How it works:

- It runs after the query, and after the row filtering of `enableDataFiltering`.
- It makes **one** `getUserPermissions` call per query, for all the records in the result, not
  one per record or field.
- It covers every operation that returns records: `findUnique`, `findFirst`, `findMany` (and
  their `OrThrow` forms), `create`, `createManyAndReturn`, `update`, `updateManyAndReturn`,
  `upsert` and `delete`. A write returns its record masked too.
- It masks nested records from `include` and `select`, by their own model's rule, at any depth.
- It fails closed: with no user, or when the permission lookup fails, every masked field is
  masked, and the extension logs a warning.
- It applies to excluded models too: `fieldMasking` names the models it covers.
- A model, field or empty action that the schema doesn't have makes `$extends` throw, so a typo
  can't leave a field unmasked. Only scalar fields can be masked.
- Record permissions need the record's `id`: select `id` when you `select` a masked model's
  fields, or only roles in the tenant count for it.

Aggregates: an `aggregate`, `groupBy` or `count` that reads a masked field (in `_sum`, `_avg`,
`_min`, `_max`, `_count`, `select`, `by`, `having` or `orderBy`) runs only when a role in the
tenant grants the field's action on the whole resource type. An aggregate spans records, so a
permission on single records can't allow it. Otherwise it throws `PermitError`, as it does when
the permission lookup fails. Aggregates that read no masked field run as usual.

What masking does not cover:

- `where`, `orderBy` and `cursor` in record queries: they use the stored value. Exclude masked
  fields from your API's filter and sort options.
- The results of raw queries (`$queryRaw`, `$executeRaw`).
- The extension doesn't ask the PDP for permissions that an ABAC condition on the record grants,
  so a field whose action is granted only that way is masked.

`example/field-masking-orders.ts` is a runnable example.

## Access Control Models

This extension supports three access control models from Permit.io:

### Role-Based Access Control (RBAC)

**What it is**: Users are assigned roles (Admin, Editor, Viewer) with predefined permissions to perform actions on resource types.

**Example**: An "Editor" role can update any document in the system.

**Best for**: Simple permission structures where access is determined by job function or user level.

### Attribute-Based Access Control (ABAC)

**What it is**: Access decisions based on attributes of users, resources, or environment.

**Examples**:

- Allow access if `user.department == document.department`
- Allow updates if `document.status == "DRAFT"`

**How it works with the extension**: Pass the user's attributes to `$forUser` or `withUser`. Each check sends the values in the query's `where` or `data` as the resource's attributes. See [Automatic Checks](#automatic-checks).

**Best for**: Dynamic rules that depend on context or data properties.

### Relationship-Based Access Control (ReBAC)

**What it is**: Permissions based on relationships between users and specific resource instances.

**Example**: A user is an "Owner" of document-123 but just a "Viewer" of document-456.

**How it works with the extension**:

- Resource instances are synced to Permit.io (with `enableResourceSync: true`)
- A check of a query with an `id` in `where` is a check of that resource instance

**Best for**: Collaborative applications where users need different permissions on different instances of the same resource type.

### Choosing the Right Model

- **RBAC**: When you need simple, role-based access control
- **ABAC**: When decisions depend on data properties or contextual information
- **ReBAC**: When users need different permissions on different instances

## Using the Prisma Permit Extension

### Setting the Active User

Every check, filter and mask runs as a user. Give each request its own user in one of two ways.

`prisma.$forUser(user)` returns a client whose queries all run as that user. It doesn't use
AsyncLocalStorage:

```ts
// Express.js example
app.get("/documents", async (req, res) => {
  const db = prisma.$forUser(req.user.id);
  res.json(await db.document.findMany());
});
```

`prisma.$permit.withUser(user, callback)` runs every query the callback starts on `prisma` as
that user, and resolves to the callback's result. It uses AsyncLocalStorage (Node.js), so it
suits a middleware that sets the user for the rest of a request:

```ts
app.use((req, res, next) => {
  void prisma.$permit.withUser(req.user.id, async () => next());
});
```

Concurrent requests on one Prisma client keep their own users with either. With `withUser`,
await every query inside the callback: a Prisma query only runs when it is awaited, and one that
is awaited after the callback has returned runs outside it.

A user is a key, or a key with attributes for ABAC:

```ts
const db = prisma.$forUser({
  key: "user@example.com",
  attributes: { department: "engineering", clearance: "high" },
});
```

**With `enableAutomaticChecks` on, a query with no user fails** with `PermitError` ("No user set
for findMany on Document"), unless its model or operation is excluded.

**Notes:**

- The user key must match the user's key in Permit.
- A `$forUser` client's user wins over an enclosing `withUser`.
- Apply `createPermitClientExtension` after your other extensions. `$forUser` builds its client
  from the client the Permit extension was applied to, so it throws on a client extended after
  it, rather than return a client without those extensions.
- Start a transaction from the `$forUser` client, `db.$transaction(...)`, so the transaction's
  queries run as its user.
- For ReBAC, the user's permissions come from the role assignments and relationships you create in
  Permit (`enableResourceSync` only creates the instances they refer to).

### RBAC Example: Document Access Control

In this example, we implement role-based access to documents with different permission levels:

- Admin: full access (create, read, update, delete)
- Customer: read-only access

#### 1. Setup RBAC in Permit.io

First, configure your resources, roles, and permissions in Permit.io:

- Create a `document` resource with `create`, `read`, `update`, `delete` actions
- Define an `admin` role with all permissions
- Define a `customer` role with only `read` permission

Next, create the users and assign roles:

- Navigate to User Management
- Click "Add user"
- Create user with Key: "admin@example.com"
- Assign "admin" role in Top Level Access
- Create another user with Key: "customer@example.com"
- Assign "customer" role in Top Level Access

#### 2. Implement with Prisma Permit

```ts
import { PermitError } from "@permitio/permit-prisma";

import { prisma } from "./db.js";

// Admin: every operation is allowed
const admin = prisma.$forUser("admin@example.com");
const document = await admin.document.create({
  data: { title: "New Document", content: "Document content", ownerId: "admin@example.com" },
});
await admin.document.update({ where: { id: document.id }, data: { title: "Updated Title" } });

// Customer: may read documents, and nothing else
const customer = prisma.$forUser("customer@example.com");
console.log(await customer.document.findMany());
try {
  await customer.document.delete({ where: { id: document.id } });
} catch (error) {
  if (!(error instanceof PermitError)) throw error;
  console.log(error.message); // Permission denied: User customer@example.com is not allowed ...
}
```

#### How It Works

Before each query, the extension asks the PDP whether the user may perform the action on the model's
resource. It runs the query if the PDP allows the action, and throws a `PermitError` if not.

For a runnable version, see `example/rbac-documents.ts`.

### ABAC Example: Medical Records Access Control

In this example, we implement attribute-based access to medical records where permissions are determined by matching the user's department with the record's department:

- Cardiologists can only access cardiology records
- Oncologists can only access oncology records

#### 1. Setup ABAC in Permit.io

First, configure resources and attributes in Permit.io:

- Create a `medical_record` resource with a `department` attribute
- Create users with a `department` attribute
- Create condition sets for user departments and resource departments
- Set policies to allow access only when departments match

#### 2. Implement with Prisma Permit

```ts
import { prisma } from "./db.js";

const cardiologist = prisma.$forUser({
  key: "doctor_cardio@example.com",
  attributes: { department: "cardiology" },
});

// Allowed: the query's department is the user's
const records = await cardiologist.medicalRecord.findMany({
  where: { department: "cardiology" },
});

// Allowed: each record is a cardiology record before and after the update
for (const { id } of records) {
  await cardiologist.medicalRecord.update({
    where: { id, department: "cardiology" },
    data: { content: "Reviewed" },
  });
}

// Denied: throws PermitError
await cardiologist.medicalRecord.findMany({ where: { department: "oncology" } });
```

#### 3. Key Points for ABAC

- The user must include attributes (pass `$forUser` or `withUser` a user with an `attributes` object).
- The extension doesn't read the stored record before a check. Put every attribute the policy uses
  in `where`, as a value: the check passes for that value, and the query touches only records that
  have it.
- An `update` must be allowed with the values it writes, too: a cardiologist can't move a record to
  another department.
- For a runnable version, see `example/abac-medical-records.ts`.

### ReBAC Example: File and Folder Permission Hierarchy

In this example, we implement relationship-based access control for a file system where:

- Folder owners have full access to folders and all files within them
- Folder viewers can only read folders and their files
- Permissions propagate through relationships (e.g., folder owner status grants file owner rights)

#### 1. Setup ReBAC in Permit.io

First, configure your resources, relationships, and instance roles in Permit.io:

1. **Create Resources**:

   - Create a `folder` resource with `create`, `read`, `update`, `delete` actions
   - Create a `file` resource with `create`, `read`, `update`, `delete` actions
   - Define a relationship: "folder is parent of file"

2. **Define Instance Roles**:

   - Create `folder#owner` role with full permissions (create, read, update, delete)
   - Create `folder#viewer` role with read-only permission
   - Create `file#owner` role with full permissions
   - Create `file#viewer` role with read-only permission

3. **Set Role Derivations**:

   - Configure `folder#owner` to derive `file#owner` when a folder is parent of a file
   - Configure `folder#viewer` to derive `file#viewer` when a folder is parent of a file

4. **Create Users and Assign Roles**:
   - Create users (e.g., "owner_user", "viewer_user")
   - Assign "owner_user" a role in the tenant that grants `create` on `folder` and `file`: a record has no instance to hold a role on before it is created

#### 2. Implement with Prisma Permit

Add `enableResourceSync: true` and `enableDataFiltering: true` to the options in `db.ts`. Resource
sync creates the instance of each new folder and file. Your code assigns the roles and creates the
relationships, with the Permit SDK client that the extension uses:

```ts
import { prisma } from "./db.js";

const { api } = prisma.$permit.client.getPermitInstance();
const owner = prisma.$forUser("owner_user");

const folder = await owner.folder.create({ data: { name: "Finance" } });
const file = await owner.file.create({ data: { name: "Budget", folderId: folder.id } });

const instance = `folder:${folder.id}`;
await api.relationshipTuples.create({
  subject: instance,
  relation: "parent",
  object: `file:${file.id}`,
});
for (const [user, role] of [
  ["owner_user", "owner"],
  ["viewer_user", "viewer"],
] as const) {
  await api.users.assignRole({ user, role, resource_instance: instance, tenant: "default" });
}
```

Once the PDP has the new data, the roles on the folder also cover its files:

```ts
import { prisma } from "./db.js";

const viewer = prisma.$forUser("viewer_user");

// The files of the folders the user may read, and no others
const files = await viewer.file.findMany();

// Denied: throws PermitError
for (const { id } of files) {
  await viewer.file.update({ where: { id }, data: { name: "Renamed" } });
}
```

#### 3. Key Points for ReBAC

- ReBAC extends basic role-based permissions with **instance-level** assignments.
- The relationship between resources (folder is parent of file) propagates permissions through the
  role derivations (folder owner → file owner).
- A foreign key such as `folderId` is not a relationship in Permit: create the relationship tuple
  when you create the record.
- `enableDataFiltering` makes `findMany()` return only the records the user has permission to read.

For a runnable version with data filtering, see `example/rebac-data-filtering.ts`.
