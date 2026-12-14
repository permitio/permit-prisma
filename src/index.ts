export type { PermitExtensionConfig } from "#src/extension-config.js";
export type {
  FieldMaskingConfig,
  FieldMaskingStrategy,
  ModelFieldMasking,
} from "#src/field-masking.js";
export type { IPermitConfig } from "#src/permit-config.js";
export type { User } from "#src/permission-models.js";
export { PermitError } from "#src/errors.js";

export {
  createPermitClientExtension,
  createPermitClientExtension as default,
} from "#src/extension.js";
