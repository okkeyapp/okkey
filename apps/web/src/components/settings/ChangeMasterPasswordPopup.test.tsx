import { fireEvent, render, screen } from "@testing-library/react";
import { MIN_MASTER_PASSWORD_LENGTH } from "@okkey/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetPublicDemoConfigCache,
  setPublicDemoConfigForTests,
} from "../../demo/publicDemoConfig";
import ChangeMasterPasswordPopup from "./ChangeMasterPasswordPopup";

const t = (key: string, values?: Record<string, string | number | boolean | Date | null | undefined>) => {
  if (values && "min" in values) {
    return `${key}:${String(values.min)}`;
  }
  return key;
};

describe("ChangeMasterPasswordPopup", () => {
  beforeEach(() => {
    resetPublicDemoConfigCache();
  });

  it("shows a validation message and blocks submit until the new password has 12 characters", () => {
    setPublicDemoConfigForTests({ status: "disabled" });
    const onSubmit = vi.fn();
    render(
      <ChangeMasterPasswordPopup open t={t} onClose={() => {}} onSubmit={onSubmit} />,
    );

    fireEvent.change(screen.getByLabelText("web.settingsPopup.vault.changePassword.oldLabel"), {
      target: { value: "old-password" },
    });
    fireEvent.change(screen.getByLabelText("web.settingsPopup.vault.changePassword.newLabel"), {
      target: { value: "12345678901" },
    });
    fireEvent.change(screen.getByLabelText("web.settingsPopup.vault.changePassword.confirmLabel"), {
      target: { value: "12345678901" },
    });

    expect(
      screen.getByText(`web.settingsPopup.vault.changePassword.tooShort:${MIN_MASTER_PASSWORD_LENGTH}`),
    ).toBeTruthy();
    const submit = screen.getByRole("button", { name: "web.settingsPopup.vault.changePassword.submit" });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("web.settingsPopup.vault.changePassword.newLabel"), {
      target: { value: "123456789012" },
    });
    fireEvent.change(screen.getByLabelText("web.settingsPopup.vault.changePassword.confirmLabel"), {
      target: { value: "123456789012" },
    });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledWith({
      oldPassword: "old-password",
      newPassword: "123456789012",
    });
  });

  it("disables the form and blocks submit when public demo mode is enabled", () => {
    setPublicDemoConfigForTests({
      status: "enabled",
      config: { email: "demo@example.com", masterPassword: "demo-pass" },
    });
    const onSubmit = vi.fn();
    render(
      <ChangeMasterPasswordPopup open t={t} onClose={() => {}} onSubmit={onSubmit} />,
    );

    expect(screen.getByTestId("change-master-password-demo-hint")).toHaveTextContent(
      "web.demo.actionUnavailable",
    );
    expect(screen.getByLabelText("web.settingsPopup.vault.changePassword.oldLabel")).toBeDisabled();
    expect(screen.getByLabelText("web.settingsPopup.vault.changePassword.newLabel")).toBeDisabled();
    expect(screen.getByLabelText("web.settingsPopup.vault.changePassword.confirmLabel")).toBeDisabled();
    expect(screen.getByTestId("change-master-password-submit")).toBeDisabled();
    fireEvent.click(screen.getByTestId("change-master-password-submit"));
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
