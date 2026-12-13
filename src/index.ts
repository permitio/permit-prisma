export type { PermitExtensionConfig } from "#src/extension-config.js";
export type { IPermitConfig } from "#src/permit-config.js";
export { PermitError } from "#src/errors.js";

export {
  createPermitClientExtension,
  createPermitClientExtension as default,
} from "#src/extension.js";
