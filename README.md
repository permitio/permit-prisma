# Fine-Grained Authorization for Prisma ORM

Permit Prisma (`@permitio/permit-prisma`) is a Prisma Client extension that integrates Permit.io's fine-grained access control into your database queries. It enables role-based, attribute-based, and relationship-based access checks (RBAC, ABAC, ReBAC) directly through the Prisma Client, securing your application at the data layer. By using this extension, you ensure that every database operation is authorized according to central policies defined in Permit.io.

The extension implements three key capabilities:

- **Direct permission checks**: Check if users are authorized to perform specific actions on resources before executing database operations
- **Permission filtering**: Automatically restrict database queries so users only see data they're authorized to access
- **Resource synchronization**: Keep your Permit.io policy engine in sync with your database by automatically ingesting resource instances and their relationships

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
  - Or run a local PDP container (default is `http://localhost:7766`, recommended for ABAC/ReBAC). Read more on running a Local Policy Check using the PDP [here](https://docs.permit.io/overview/perform-a-local-policy-check/)
- Define your resources, actions, roles and policies in Permit.io's dashboard or via the API before using the extension. At minimum, you'll need to:
  - Create resources matching your Prisma models
  - Define actions (e.g., create, read, update, delete)
  - Create roles and assign permissions

# Usage and Setup

To use the extension, import it and extend your Prisma Client instance:

```ts
import { PrismaClient } from "@prisma/client";
import { createPermitClientExtension } from "@permitio/permit-prisma";

const prisma = new PrismaClient().$extends(
  createPermitClientExtension({
    permitConfig: {
      token: "<YOUR_PERMIT_API_KEY>", // Permit.io API Key (required)
      pdp: "http://localhost:7766", // PDP address (required)
    },
    enableAutomaticChecks: true, // Enable automatic checks
    enableResourceSync: true, // Sync resource instances with Permit.io
    enableAttributeSync: true, // Sync resource attributes with Permit.io
    enableDataFiltering: false, // Enable automatic query filtering by permissions
  }),
);
```

### In the above setup:

- `permitConfig` is the object containing all Permit.io SDK configuration parameters:
  - `permitConfig.token` is your secret API key for Permit (required). This connects the extension to Permit's policy engine.
  - `permitConfig.pdp` is the URL of the Permit Policy Decision Point service. For local development, it defaults to `http://localhost:7766`. For production with Permit's cloud PDP, this will be automatically configured when using your API token.
  - `permitConfig.debug` (optional): Set to `true` to enable detailed logging from the Permit SDK.
- `enableAutomaticChecks` (default: `false`): **Critical setting** that enables permission enforcement. If set to `true`, the extension will automatically check permissions for all Prisma operations and block unauthorized actions. If `false`, you'll need to handle permission checks manually using methods like `prisma.$permit.check()` or `prisma.$permit.enforceCheck()`. This must be enabled for `enableAutoSync` and `enableDataFiltering` to work.

- `enableResourceSync` (default: `false`): If `true`, the extension will automatically sync resource instances (entity IDs) with Permit.io during create/update/delete operations. This is essential for relationship-based access control (ReBAC) where permissions are assigned to specific resource instances.

- `enableAttributeSync` (default: `false`): If `true`, the extension will automatically sync resource attributes with Permit.io. This is important for attribute-based access control (ABAC) where permissions depend on resource properties.

- `enableDataFiltering` if `true`, enables pre-fetch filtering where read queries (find, findMany) are automatically modified to include only records the active user is permitted to access. The extension adds an `id IN (...)` clause to your queries before they reach the database. If `false`, you can still manually filter using the provided `filterQueryResults` method. Requires `enableAutomaticChecks: true`.

**Recommended configurations:**

- For RBAC: `{ enableAutomaticChecks: true }`
- For ABAC: `{ enableAutomaticChecks: true, enableAttributeSync: true }`
- For ReBAC: `{ enableAutomaticChecks: true, enableResourceSync: true, enableDataFiltering: true }`
- For combined models: `{ enableAutomaticChecks: true, enableResourceSync: true, enableAttributeSync: true, enableDataFiltering: true }`

---

### Additional Configuration Options

- `defaultTenant` (default: `"default"`): The tenant key to associate with synced resources. Useful in multi-tenant applications where resources need to be isolated by tenant.

- `resourceTypeMapping` (optional): A custom map from Prisma model names to Permit resource types. Useful if your model names don't match your Permit resource keys.
  Example: `{ User: "customer", BlogPost: "article" }`

- `excludedModels` (optional): An array of model names to skip from permission checks or syncing.
  Example: `["Log", "Audit", "SystemConfig"]`

- `excludedOperations` (optional): An array of Prisma operations to skip from checking.
  Example: `["findFirst", "count", "aggregate"]`

These options can be combined with the core settings to customize the extension's behavior for your specific application needs.

## Configuration Options

Below is a full summary of the configuration options you can pass to `createPermitClientExtension()`:

| Option                  | Required | Default             | Description                                                                                                                                  |
| ----------------------- | -------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `permitConfig`          | Yes      | _None_              | The Permit.io SDK config object. Must include `token`, `pdp`, and other core settings. See `IPermitConfig`.                                  |
| `enableResourceSync`    | No       | `false`             | If `true`, resource instances (e.g., rows) are automatically synced with Permit.io on create/update/delete. Essential for ReBAC permissions. |
| `enableAttributeSync`   | No       | `false`             | If `true`, resource attributes are synced with Permit.io. Important for ABAC permissions that depend on resource properties.                 |
| `enableDataFiltering`   | No       | `false`             | If `true`, adds row-level filtering on `findMany()` queries to return only records the user has access to. Most useful with ReBAC.           |
| `enableAutomaticChecks` | No       | `false`             | If `true`, automatically checks permissions on all Prisma queries and mutations, rejecting unauthorized actions.                             |
| `defaultTenant`         | No       | `'default'`         | The default tenant ID to use when syncing resource instances to Permit.                                                                      |
| `resourceTypeMapping`   | No       | `{}` (empty object) | A map of Prisma model names to Permit resource types. Useful when your model names differ from Permit's resource types.                      |
| `excludedModels`        | No       | `[]`                | List of model names to skip from automatic permission checks.                                                                                |
| `excludedOperations`    | No       | `[]`                | List of operations to skip from automatic permission checks (e.g., `['createMany']`).                                                        |
| `fieldMasking`          | No       | _None_ (off)        | Per model, the fields to mask and the Permit action that allows reading each one. See [Field Masking](#field-masking).                       |

### Notes

- At a minimum, `permitConfig.token` and `permitConfig.pdp` are required to use the extension.
- `enableAutomaticChecks` must be set to `true` for `enableResourceSync`, `enableAttributeSync` and `enableDataFiltering` to work.
- With `enableResourceSync` or `enableAttributeSync`, a `create`, `update` or `delete` is
  checked before it runs, and the instance is synced to Permit after it.
- Permit.io works with a "first to allow" model, meaning if a user is granted permission by any policy type (RBAC, ABAC, or ReBAC), the action will be permitted.

**Example configurations for different scenarios:**

```ts
// Basic RBAC setup
createPermitClientExtension({
  permitConfig: { token: "YOUR_API_KEY", pdp: "http://localhost:7766" },
  enableAutomaticChecks: true,
});

// ABAC setup with attribute syncing
createPermitClientExtension({
  permitConfig: { token: "YOUR_API_KEY", pdp: "http://localhost:7766" },
  enableAutomaticChecks: true,
  enableAttributeSync: true,
});

// ReBAC setup with full features
createPermitClientExtension({
  permitConfig: { token: "YOUR_API_KEY", pdp: "http://localhost:7766" },
  enableAutomaticChecks: true,
  enableResourceSync: true,
  enableDataFiltering: true,
});

createPermitClientExtension({
  permitConfig: { token: "YOUR_API_KEY", pdp: "http://localhost:7766" },
  enableAutomaticChecks: true,
  enableResourceSync: true,
  enableAttributeSync: true,
  enableDataFiltering: true,
});
```

## Migrating from 0.0.x to 0.1.0

- **`setUser()` is removed.** It set one user for every request on the client, so concurrent
  requests could be checked as each other's user. In a server, replace `prisma.$permit.setUser(u)`
  followed by queries on `prisma` with queries on `prisma.$forUser(u)`; in a middleware, wrap
  the rest of the request in `prisma.$permit.withUser(u, next)`. In a script, keep a
  `const db = prisma.$forUser(u)` and query through it.
- **A query with no user fails** with `PermitError` when `enableAutomaticChecks` is on, unless
  its model or operation is excluded. It used to run unchecked.
- **`enableAutoSync` and `accessControlModel` are removed**, and so is the `AccessControlModel`
  export. Replace `enableAutoSync` with `enableResourceSync` or `enableAttributeSync`, and delete
  `accessControlModel`: a check sends the record's key and attributes whenever the query has them,
  and `enableDataFiltering` needs no model setting. TypeScript reports the old options, but
  JavaScript ignores them, so a leftover `enableAutoSync: true` syncs nothing.
- **`enableDataFiltering` always filters `findMany`.** It did nothing unless `accessControlModel`
  was ReBAC. It keeps only records the user has a permission on as resource instances: a user
  whose role is in the tenant gets an empty list, so turn it off if your roles are all there.
- **`filterQueryResults()` returns the records you pass it**, not `{ type, id, attributes }`
  objects made from them.
- **Resource sync checks before the write.** With `enableResourceSync` or `enableAttributeSync`,
  a `create`, `update` or `delete` is checked before it runs and not again after it.
- **The extension uses `permitio` 3**, not 2. If your code also uses `permitio`, or the SDK client
  that `prisma.$permit.client.getPermitInstance()` returns, follow the SDK's
  [migration guide](https://github.com/permitio/permit-node/blob/main/MIGRATION.md).
- **A bad token or URL fails at startup.** `createPermitClientExtension()` throws `TypeError` for a
  `token` that is empty or contains whitespace, and for a `pdp` or `apiUrl` that is not an
  `http://` or `https://` URL. 0.0.x accepted them.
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
    permitConfig: { token: process.env.PERMIT_API_KEY, pdp: "http://localhost:7766" },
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

- `where`, `orderBy` and `cursor` on a masked field still work in record queries, so a user
  can learn about a masked value by filtering or sorting on it. Exclude those fields from your
  API's filter and sort options.
- Raw queries (`$queryRaw`, `$executeRaw`) bypass the extension.
- The Node.js SDK's `getUserPermissions` does not ask the PDP for ABAC-derived permissions on
  single records, so a field action granted only through an ABAC condition on the record is
  masked.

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

**How it works with the extension**: When `enableAutoSync` is on, resource attributes are automatically synced to Permit.io for policy evaluation.

**Best for**: Dynamic rules that depend on context or data properties.

### Relationship-Based Access Control (ReBAC)

**What it is**: Permissions based on relationships between users and specific resource instances.

**Example**: A user is an "Owner" of document-123 but just a "Viewer" of document-456.

**How it works with the extension**:

- Resource instances are synced to Permit.io (with `enableAutoSync: true`)
- Permission checks include the specific resource instance ID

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
- For ReBAC, the relationships between users and resources come from the resource instances and
  roles in Permit (`enableResourceSync` keeps the instances in sync with your rows).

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
import { PrismaClient } from "@prisma/client";
import { createPermitClientExtension } from "@permitio/permit-prisma";

// Configure the extension with RBAC
const prisma = new PrismaClient().$extends(
  createPermitClientExtension({
    permitConfig: {
      token: process.env.PERMIT_API_KEY!,
      pdp: "http://localhost:7766",
    },
    enableAutomaticChecks: true, // Automatically enforce permissions
  }),
);

// Admin user operations
async function adminOperations() {
  const db = prisma.$forUser("admin@example.com");

  // Admin can create documents (allowed)
  const doc = await db.document.create({
    data: {
      title: "New Document",
      content: "Document content",
      ownerId: "admin@example.com",
    },
  });

  // Admin can read documents (allowed)
  const docs = await db.document.findMany();

  // Admin can update documents (allowed)
  await db.document.update({
    where: { id: doc.id },
    data: { title: "Updated Title" },
  });

  // Admin can delete documents (allowed)
  await db.document.delete({ where: { id: doc.id } });
}

// Customer user operations
async function customerOperations() {
  const db = prisma.$forUser("customer@example.com");

  // Customer can read documents (allowed)
  const docs = await db.document.findMany();

  try {
    // Customer cannot create documents (denied)
    await db.document.create({
      data: {
        title: "Unauthorized Creation",
        content: "This will fail",
        ownerId: "customer@example.com",
      },
    });
  } catch (error) {
    // Permission denied error
  }

  // All other operations will similarly be denied
}
```

#### How It Works

The extension automatically:

Intercepts all Prisma operations
Checks if the current user has permission for the operation
Allows or denies the operation based on the user's role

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
import { PrismaClient } from "@prisma/client";
import { createPermitClientExtension } from "@permitio/permit-prisma";

// Configure the extension with ABAC
const prisma = new PrismaClient().$extends(
  createPermitClientExtension({
    permitConfig: {
      token: process.env.PERMIT_API_KEY!,
      pdp: "http://localhost:7766",
    },
    enableAutomaticChecks: true,
  }),
);

// Example: Cardiologist operations
async function cardiologistOperations() {
  const db = prisma.$forUser({
    key: "doctor_cardio@example.com",
    attributes: {
      department: "cardiology",
    },
  });

  // Can access cardiology records (ALLOWED)
  const cardioRecords = await db.medicalRecord.findMany({
    where: { department: "cardiology" },
  });

  // Can update cardiology records (ALLOWED)
  if (cardioRecords.length > 0) {
    await db.medicalRecord.update({
      where: { id: cardioRecords[0].id },
      data: {
        content: "Updated by cardiologist",
        department: "cardiology", // Must include department
      },
    });
  }

  // Cannot access oncology records (DENIED)
  try {
    await db.medicalRecord.findMany({
      where: { department: "oncology" },
    });
  } catch (error) {
    // Permission denied
  }
}

// Example: Oncologist operations
async function oncologistOperations() {
  const db = prisma.$forUser({
    key: "doctor_onco@example.com",
    attributes: {
      department: "oncology",
    },
  });

  // Can access oncology records (ALLOWED)
  const oncoRecords = await db.medicalRecord.findMany({
    where: { department: "oncology" },
  });

  // Cannot access cardiology records (DENIED)
  try {
    await db.medicalRecord.findMany({
      where: { department: "cardiology" },
    });
  } catch (error) {
    // Permission denied
  }
}
```

#### 3. Key Points for ABAC

- The user must include attributes (pass `$forUser` or `withUser` a user with an `attributes` object).
- Resources must have corresponding attributes for policy evaluation.
- When updating records, include all attributes used in permission decisions.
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
   - Assign instance roles to users (e.g., "owner_user" as owner of folder1, "viewer_user" as viewer of folder1)

#### 2. Implement with Prisma Permit

```ts
import { PrismaClient } from "@prisma/client";
import { createPermitClientExtension } from "@permitio/permit-prisma";

// Configure the extension with ReBAC
const prisma = new PrismaClient().$extends(
  createPermitClientExtension({
    permitConfig: {
      token: process.env.PERMIT_API_KEY!,
      pdp: "http://localhost:7766",
    },
    enableAutomaticChecks: true,
  }),
);

// Owner user operations
async function ownerOperations() {
  const db = prisma.$forUser("owner_user");

  // Create a new folder (allowed)
  const folder = await db.folder.create({
    data: {
      name: "Owner's New Folder",
      ownerId: "owner_user",
    },
  });

  // Create a file in the folder (allowed)
  const file = await db.file.create({
    data: {
      name: "Owner's File",
      content: "Content created by owner",
      folderId: folder.id, // This establishes the relationship
    },
  });

  // Update the file (allowed)
  await db.file.update({
    where: { id: file.id },
    data: { content: "Modified content" },
  });

  // Read all files (returns all files the owner can access)
  const files = await db.file.findMany();
}

// Viewer user operations
async function viewerOperations() {
  const db = prisma.$forUser("viewer_user");

  // Try to create a folder (denied)
  try {
    await db.folder.create({
      data: {
        name: "Viewer's Folder",
        ownerId: "viewer_user",
      },
    });
  } catch (error) {
    // Permission denied error
  }

  // Read a folder (allowed)
  const folder = await db.folder.findUnique({
    where: { id: "folder1" },
  });

  // Read files (allowed, returns only files the viewer can access)
  const files = await db.file.findMany();

  // Try to update a file (denied)
  try {
    await db.file.update({
      where: { id: "file1" },
      data: { content: "Attempt to modify" },
    });
  } catch (error) {
    // Permission denied error
  }
}
```

### 3. Key Points for ReBAC

- ReBAC extends basic role-based permissions with **instance-level** assignments
- The relationship between resources (folder is parent of file) is used to propagate permissions
- Role derivations (e.g., folder owner → file owner) create permission inheritance
- When `enableResourceSync` is enabled, relationships established in your data model are automatically synced to Permit.io
- `enableDataFiltering` ensures queries like `findMany()` only return resources the user has permission to access

The key advantage of ReBAC is that it maps naturally to real-world ownership and access patterns. Users can have different roles on different instances of the same resource type, and permissions flow naturally through relationships.

For a runnable version with data filtering, see `example/rebac-data-filtering.ts`.
