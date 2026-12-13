import createPermitClientExtension, {
  createPermitClientExtension as named,
  PermitError,
} from "@permitio/permit-prisma";
import type { IPermitConfig, PermitExtensionConfig } from "@permitio/permit-prisma";

const permitConfig: IPermitConfig = { token: "token", pdp: "http://localhost:7766" };
const config: PermitExtensionConfig = { permitConfig, enableAutomaticChecks: true };

export const extension = createPermitClientExtension(config);
export const same: typeof extension = named(config);
export const error: Error = new PermitError("denied");
