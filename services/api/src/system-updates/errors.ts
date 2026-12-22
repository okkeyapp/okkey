/** Typed failure for self-host system updates. License state is never a cause. */
export class SystemUpdateError extends Error {
  readonly code: string;
  readonly statusCode: number;
  /** Optional machine-readable apply/rollback stage (backward-compatible). */
  readonly stage?: string;

  constructor(statusCode: number, code: string, message: string, stage?: string) {
    super(message);
    this.name = "SystemUpdateError";
    this.statusCode = statusCode;
    this.code = code;
    if (stage) {
      this.stage = stage;
    }
  }
}

export function isSystemUpdateError(error: unknown): error is SystemUpdateError {
  return error instanceof SystemUpdateError;
}

/**
 * Returned when an enterprise feed/apply needs `OKKEY_LICENSE_KEY` and it is unset.
 * Do not include secret values. UI maps `LICENSE_KEY_MISSING` to localized copy.
 */
export const LICENSE_KEY_MISSING_MESSAGE =
  "OKKEY_LICENSE_KEY is not set. Add it to .env, restart api and update-agent, then retry the enterprise update. Nothing was changed";

export function licenseKeyMissingError(): SystemUpdateError {
  return new SystemUpdateError(400, "LICENSE_KEY_MISSING", LICENSE_KEY_MISSING_MESSAGE);
}
