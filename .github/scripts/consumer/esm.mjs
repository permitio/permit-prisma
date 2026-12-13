import createPermitClientExtension, {
  createPermitClientExtension as named,
  PermitError,
} from "@permitio/permit-prisma";

if (createPermitClientExtension !== named || typeof PermitError !== "function") {
  throw new TypeError("import did not load the extension factory and PermitError");
}
