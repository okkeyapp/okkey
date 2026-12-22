import { DEFAULT_WORKSPACE_MONITORING_CARD_SETTINGS, type WorkspaceMonitoringCardSettings } from "@okkey/types";
import { act, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import {
  resetMonitoringCardSettingsCacheForTests,
  useMonitoringCardSettingsResource,
} from "./monitoringCardSettingsResource";
import { monitoringConfigureButtonState, monitoringSettingsLocked } from "./monitoringConfigureButtonState";

type Load = (workspaceId: string) => Promise<WorkspaceMonitoringCardSettings>;

function deferredLoad() {
  const pending: { resolve: (value: WorkspaceMonitoringCardSettings) => void; reject: (error: unknown) => void }[] =
    [];
  const load: Load = () =>
    new Promise((resolve, reject) => {
      pending.push({ resolve, reject });
    });
  return { pending, load };
}

function Probe({ locked, workspaceId, load }: { locked: boolean; workspaceId: string; load: Load }) {
  const entry = useMonitoringCardSettingsResource(workspaceId, true, load);
  const button = monitoringConfigureButtonState({
    canConfigure: true,
    status: entry.status,
    locked,
    saving: false,
  });
  return (
    <div>
      {button.shown ? (
        <button type="button" aria-label="Configure" disabled={button.disabled}>
          Configure
        </button>
      ) : null}
      <span data-testid="settings-status">{entry.status}</span>
    </div>
  );
}

afterEach(() => {
  resetMonitoringCardSettingsCacheForTests();
});

describe("monitoring settings lock", () => {
  it("follows readOnly from the shell and falls back to the plan check", () => {
    expect(monitoringSettingsLocked({ readOnly: true, featureGranted: true })).toBe(true);
    expect(monitoringSettingsLocked({ readOnly: false, featureGranted: false })).toBe(false);
    expect(monitoringSettingsLocked({ featureGranted: false })).toBe(true);
    expect(monitoringSettingsLocked({ featureGranted: true })).toBe(false);
  });

  it("hides configure without settings.put", () => {
    expect(
      monitoringConfigureButtonState({ canConfigure: false, status: "ready", locked: false, saving: false }),
    ).toEqual({ shown: false, disabled: true });
  });
});

describe("card settings resource under StrictMode", () => {
  it("reaches ready and enables configure", async () => {
    const { pending, load } = deferredLoad();
    render(
      <StrictMode>
        <Probe locked={false} workspaceId="ws-free" load={load} />
      </StrictMode>,
    );

    expect(screen.getByRole("button", { name: "Configure" })).toBeDisabled();
    expect(screen.getByTestId("settings-status")).toHaveTextContent("loading");
    expect(pending.length).toBeGreaterThanOrEqual(1);

    await act(async () => {
      for (const request of pending) {
        request.resolve({ ...DEFAULT_WORKSPACE_MONITORING_CARD_SETTINGS, weak: false });
      }
      await Promise.resolve();
    });

    expect(screen.getByTestId("settings-status")).toHaveTextContent("ready");
    expect(screen.getByRole("button", { name: "Configure" })).toBeEnabled();
  });

  it("keeps configure disabled while locked", async () => {
    const { pending, load } = deferredLoad();
    render(
      <StrictMode>
        <Probe locked workspaceId="ws-locked" load={load} />
      </StrictMode>,
    );
    await act(async () => {
      for (const request of pending) {
        request.resolve(DEFAULT_WORKSPACE_MONITORING_CARD_SETTINGS);
      }
      await Promise.resolve();
    });
    expect(screen.getByTestId("settings-status")).toHaveTextContent("ready");
    expect(screen.getByRole("button", { name: "Configure" })).toBeDisabled();
  });

  it("leaves the pending state after a failed load", async () => {
    const { pending, load } = deferredLoad();
    render(
      <StrictMode>
        <Probe locked={false} workspaceId="ws-error" load={load} />
      </StrictMode>,
    );
    await act(async () => {
      for (const request of pending) {
        request.reject(new Error("network"));
      }
      await Promise.resolve();
    });
    expect(screen.getByTestId("settings-status")).toHaveTextContent("error");
    expect(screen.getByRole("button", { name: "Configure" })).toBeEnabled();
  });
});
