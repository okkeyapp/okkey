import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../items/WorkspaceItemsContext", () => ({
  useWorkspaceItems: () => ({
    records: [
      {
        id: "login-google",
        vaultId: "vault-1",
        folderId: null,
        categoryId: "login",
        urls: ["https://accounts.google.com"],
        title: "Google",
        description: "accounts.google.com",
        tags: [],
        date: new Date("2026-01-01"),
        favorite: false,
        archived: false,
        deleted: false,
      },
      {
        id: "login-self",
        vaultId: "vault-1",
        folderId: null,
        categoryId: "login",
        urls: ["https://app.example.com"],
        title: "This app",
        description: "",
        tags: [],
        date: new Date("2026-01-01"),
        favorite: false,
        archived: false,
        deleted: false,
      },
      {
        id: "note-1",
        vaultId: "vault-1",
        folderId: null,
        categoryId: "secure_note",
        urls: [],
        title: "Not a login",
        description: "",
        tags: [],
        date: new Date("2026-01-01"),
        favorite: false,
        archived: false,
        deleted: false,
      },
      {
        id: "login-deleted",
        vaultId: "vault-1",
        folderId: null,
        categoryId: "login",
        urls: [],
        title: "Deleted login",
        description: "",
        tags: [],
        date: new Date("2026-01-01"),
        favorite: false,
        archived: false,
        deleted: true,
      },
    ],
  }),
}));

vi.mock("../../auth/AuthVaultContext", () => ({
  useAuthVault: () => ({ accessToken: "token" }),
}));

vi.mock("../../items/faviconMode", () => ({
  useClientWebsiteIconSrc: () => null,
}));

vi.mock("../../items/useItemFaviconAttachmentUrl", () => ({
  useItemFaviconAttachmentUrl: () => ({ imageSrc: undefined, loading: false }),
}));

vi.mock("../../items/useResolvedVaultEncryptionKey", () => ({
  useResolvedVaultEncryptionKey: () => null,
}));

vi.mock("./ItemRecordFavicon", () => ({
  default: () => <span data-testid="favicon" />,
}));

import SignInWithField from "./SignInWithField";

const t = (key: string) =>
  (
    {
      "web.newItemPopup.signInWith.label": "Sign in with",
      "web.newItemPopup.signInWith.none": "No linked account",
      "web.newItemPopup.signInWith.search": "Search by title",
      "web.newItemPopup.signInWith.searchLabel": "Search logins",
      "web.newItemPopup.signInWith.searchEmpty": "No login items found",
      "web.newItemPopup.signInWith.addAccount": "Add account",
      "web.newItemPopup.signInWith.removeAria": "Remove linked account",
      "web.items.detail.signInWith.linkLost": "Link lost",
    } as Record<string, string>
  )[key] ?? key;

describe("SignInWithField", () => {
  it("lists other login items and excludes self, notes, and deleted items", async () => {
    const onValueChange = vi.fn();
    render(
      <SignInWithField
        t={t}
        value={[]}
        onValueChange={onValueChange}
        excludeItemId="login-self"
      />,
    );

    fireEvent.focus(screen.getByPlaceholderText("Search by title"));
    fireEvent.change(screen.getByPlaceholderText("Search by title"), {
      target: { value: "G" },
    });

    const list = await screen.findByText("Google");
    expect(list).toBeTruthy();
    expect(screen.queryByText("This app")).toBeNull();
    expect(screen.queryByText("Not a login")).toBeNull();
    expect(screen.queryByText("Deleted login")).toBeNull();
  });

  it("selects a login and can remove it", async () => {
    const onValueChange = vi.fn();
    const { rerender } = render(
      <SignInWithField t={t} value={[]} onValueChange={onValueChange} />,
    );

    fireEvent.change(screen.getByPlaceholderText("Search by title"), {
      target: { value: "Google" },
    });
    fireEvent.click(await screen.findByText("Google"));
    expect(onValueChange).toHaveBeenCalledWith(["login-google"]);

    onValueChange.mockClear();
    rerender(<SignInWithField t={t} value={["login-google"]} onValueChange={onValueChange} />);
    fireEvent.click(screen.getByLabelText("Remove linked account"));
    expect(onValueChange).toHaveBeenCalledWith([]);
  });

  it("shows Add account only after a selection, then hides it while searching", () => {
    const { rerender } = render(<SignInWithField t={t} value={[]} onValueChange={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Add account" })).toBeNull();

    rerender(<SignInWithField t={t} value={["login-google"]} onValueChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Add account" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
    expect(screen.getByPlaceholderText("Search by title")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add account" })).toBeNull();
  });
});
