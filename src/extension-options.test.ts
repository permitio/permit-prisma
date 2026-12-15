import { describe, expect, it } from "vitest";

import { createPermitClientExtension } from "#src/extension.js";
import type { IPermitConfig } from "#src/permit-config.js";

// With the real Permit SDK, which checks its options before it sends a request.

const valid: IPermitConfig = { token: "test-token", pdp: "http://localhost:7766" };

describe("createPermitClientExtension's permitConfig", () => {
  it.each<[string, Partial<IPermitConfig>, string]>([
    ["an empty token", { token: "" }, "Invalid token"],
    ["a token with a line break", { token: "test-token\n" }, "Invalid token"],
    ["a PDP URL without a scheme", { pdp: "localhost:7766" }, "Invalid pdp"],
    ["an API URL without a scheme", { apiUrl: "api.example.test" }, "Invalid apiUrl"],
  ])("is refused with a TypeError for %s", (_option, invalid, message) => {
    const create = () => createPermitClientExtension({ permitConfig: { ...valid, ...invalid } });

    expect(create).toThrow(TypeError);
    expect(create).toThrow(message);
  });
});
