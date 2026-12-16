import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** The permissions the stub's `/user-permissions` returns, by user key. */
export type PermissionsByUser = Record<string, Record<string, { permissions: string[] }>>;

/** A `/user-permissions` request the stub received. */
export interface PermissionsRequest {
  user: { key: string };
  tenants?: string[];
  resources?: string[];
  resource_types?: string[];
  context?: Record<string, unknown>;
}

/** An `/allowed` request the stub received. */
export interface Check {
  user: { key: string; attributes?: Record<string, unknown> };
  action: string;
  resource: { type: string; key?: string; tenant: string; attributes?: Record<string, unknown> };
}

/** One check of an `/allowed/bulk` request the stub received. */
export interface BulkCheck {
  user: { key: string };
  action: string;
  resource: { type: string; key: string; tenant: string };
  context: Record<string, unknown>;
}

export interface StubPdp {
  url: string;
  /** The body of each `/allowed` request as sent: parsing it would round large numbers. */
  checkBodies: string[];
  permissionRequests: PermissionsRequest[];
  bulkRequests: BulkCheck[][];
  close(): Promise<void>;
}

function readBody(request: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      resolve(body);
    });
    request.on("error", reject);
  });
}

function grants(permissions: PermissionsByUser, { user, action, resource }: BulkCheck): boolean {
  const granted = permissions[user.key]?.[`${resource.type}:${resource.key}`]?.permissions ?? [];
  return granted.includes(`${resource.type}:${action}`);
}

/**
 * Starts an HTTP server that answers the PDP endpoints the Permit SDK calls: `/allowed` answers
 * with `policy`, which allows every check if not given, `/allowed/bulk` allows the checks
 * `permissions` grants on the record, and `/user-permissions` returns the user's entry of
 * `permissions`, or a 500 for a user listed in `failingUsers`. Every other path, the Permit API
 * included, gets a 404.
 */
export async function startStubPdp(
  permissions: PermissionsByUser,
  failingUsers: readonly string[],
  policy: (check: Check) => boolean = () => true,
): Promise<StubPdp> {
  const checkBodies: string[] = [];
  const permissionRequests: PermissionsRequest[] = [];
  const bulkRequests: BulkCheck[][] = [];
  const server = createServer((request, response) => {
    void readBody(request).then((body) => {
      response.setHeader("content-type", "application/json");
      if (request.method === "POST" && request.url === "/allowed") {
        checkBodies.push(body);
        const allow = policy(JSON.parse(body) as Check);
        response.end(JSON.stringify({ allow }));
        return;
      }
      if (request.method === "POST" && request.url === "/allowed/bulk") {
        const checks = JSON.parse(body) as BulkCheck[];
        bulkRequests.push(checks);
        const allow = checks.map((check) => ({ allow: grants(permissions, check) }));
        response.end(JSON.stringify({ allow }));
        return;
      }
      if (request.method === "POST" && request.url === "/user-permissions") {
        const query = JSON.parse(body) as PermissionsRequest;
        permissionRequests.push(query);
        if (failingUsers.includes(query.user.key)) {
          response.statusCode = 500;
          response.end(JSON.stringify({ detail: "stub PDP failure" }));
          return;
        }
        response.end(JSON.stringify(permissions[query.user.key] ?? {}));
        return;
      }
      response.statusCode = 404;
      response.end("{}");
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    checkBodies,
    permissionRequests,
    bulkRequests,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) {
            resolve();
          } else {
            reject(error);
          }
        });
      }),
  };
}
