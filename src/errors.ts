/** The error the extension throws when a permission check denies or cannot run. */
export class PermitError extends Error {
  override readonly name = "PermitError";
}
