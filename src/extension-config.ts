import type { IPermitConfig } from "#src/permit-config.js";

export interface PermitExtensionConfig {
  permitConfig: IPermitConfig;
  enableAutomaticChecks?: boolean;
  enableResourceSync?: boolean;
  enableAttributeSync?: boolean;
  enableDataFiltering?: boolean;
  defaultTenant?: string;
  resourceTypeMapping?: Record<string, string>;
  excludedModels?: string[];
  excludedOperations?: string[];
}
