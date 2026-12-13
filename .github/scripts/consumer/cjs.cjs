const loaded = require("@permitio/permit-prisma");

if (
  typeof loaded.default !== "function" ||
  loaded.createPermitClientExtension !== loaded.default ||
  typeof loaded.PermitError !== "function"
) {
  throw new TypeError("require did not load the extension factory and PermitError");
}
