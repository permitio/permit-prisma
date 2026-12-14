# Examples

Runnable examples of `@permitio/permit-prisma` with Prisma 7 and PostgreSQL. Each script checks
its queries against your Permit environment through a PDP. The extension comes from this
repository (`file:..`), so the examples show the code in this branch.

| Script                    | Shows                                                         |
| ------------------------- | ------------------------------------------------------------- |
| `rbac-documents.ts`       | RBAC: tenant roles decide create, read, update and delete     |
| `abac-medical-records.ts` | ABAC: a user attribute and a record attribute decide reads    |
| `rebac-data-filtering.ts` | ReBAC data filtering: `findMany` returns only allowed folders |
| `field-masking-orders.ts` | Field masking: who sees an order's price, discount and costs  |

## Requirements

- Node.js 22.18 or later, which runs the `.ts` files directly.
- PostgreSQL. For a local one:
  `docker run -d --name permit-prisma-examples-db -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:18`
- A Permit environment's API key and a PDP. The local PDP container:
  `docker run -d --name permit-pdp -p 7766:7000 -e PDP_API_KEY="$PERMIT_API_KEY" permitio/pdp-v2:latest`

## Setup

```sh
npm --prefix .. ci && npm --prefix .. run build   # build the extension
npm ci
export DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
export PERMIT_API_KEY=<your environment's API key>
export PERMIT_PDP_URL=http://localhost:7766       # the default
npm run generate && npm run db:push && npm run seed
```

## The Permit policy each example needs

Create these in the Permit dashboard or through the API, then assign the roles to the users.

### `npm run rbac`

- Resource `document` with the actions `create`, `read`, `update`, `delete`.
- Role `admin` with all four; role `viewer` with `read`.
- `admin@example.com` is an `admin`, `viewer@example.com` a `viewer`.

### `npm run abac`

- Resource `medical_record` with the action `read` and the attribute `department` (string).
- User attribute `department` (string).
- A user set "doctors" (role `doctor`) and a resource set "same department" (`department`
  equals the user's `department`); `doctor` may `read` that resource set.
- `doctor@example.com` is a `doctor` with `department: cardiology`. The script also sends the
  attribute with the user.

### `npm run rebac`

- Resource `folder` with the action `read` and the resource role `viewer`, which grants
  `read`.
- Resource instances `folder:finance` and `folder:engineering`.
- `alice@example.com` is a `viewer` of `folder:finance` only.

### `npm run field-masking`

- Resource `order` with the actions `read`, `read_price`, `read_discount`.
- Resource `line_item` with the actions `read`, `read_cost`.
- Role `finance`: every action of both. Role `sales`: `order:read`, `order:read_price`,
  `line_item:read`. Role `support`: `order:read`, `line_item:read`.
- `finance@example.com`, `sales@example.com` and `support@example.com` have those roles.

`finance@example.com` sees every price, discount and cost; `sales@example.com` sees prices but
`discount: null` and no `unitCost`; `support@example.com` sees neither.
