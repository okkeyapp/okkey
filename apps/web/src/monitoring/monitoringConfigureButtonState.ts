import type { CardSettingsStatus } from "./monitoringCardSettingsResource";

/**
 * `readOnly` from the shell wins. When it is omitted, fall back to the local plan check.
 * Monitoring is on for every catalog tier; only a custom plan override turns it off.
 */
export function monitoringSettingsLocked(input: {
  readOnly?: boolean;
  featureGranted: boolean;
}): boolean {
  if (typeof input.readOnly === "boolean") {
    return input.readOnly;
  }
  return !input.featureGranted;
}

/** Configure stays in the tree while settings load. Pending and a locked plan only disable it. */
export function monitoringConfigureButtonState(input: {
  canConfigure: boolean;
  status: CardSettingsStatus;
  locked: boolean;
  saving: boolean;
}): { shown: boolean; disabled: boolean } {
  if (!input.canConfigure) {
    return { shown: false, disabled: true };
  }
  const pending = input.status === "idle" || input.status === "loading";
  return {
    shown: true,
    disabled: pending || input.locked || input.saving,
  };
}
