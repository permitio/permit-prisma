import type { FieldMaskingConfig } from "#src/field-masking.js";
import type { IPermitConfig } from "#src/permit-config.js";

export interface PermitExtensionConfig {
  permitConfig: IPermitConfig;
  enableAutomaticChecks?: boolean;
  enableResourceSync?: boolean;
  enableAttributeSync?: boolean;
  enableDataFiltering?: boolean;
  /** Masks the fields a user may not read in query results, per model. Off when unset. */
  fieldMasking?: FieldMaskingConfig;
  defaultTenant?: string;
  resourceTypeMapping?: Record<string, string>;
  excludedModels?: string[];
  excludedOperations?: string[];
}
