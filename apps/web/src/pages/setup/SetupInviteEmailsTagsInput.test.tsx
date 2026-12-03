import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import SetupInviteEmailsTagsInput, {
  type SetupInviteEmailsTagsInputHandle,
} from "./SetupInviteEmailsTagsInput";

afterEach(() => {
  cleanup();
});

describe("SetupInviteEmailsTagsInput", () => {
  it("flush commits a typed draft so wizard Continue does not drop invitees", () => {
    const onChange = vi.fn();
    const ref = createRef<SetupInviteEmailsTagsInputHandle>();

    render(
      <SetupInviteEmailsTagsInput
        ref={ref}
        value={[]}
        removeTagAriaLabel={(tag) => `Remove ${tag}`}
        inputAriaLabel="Invite emails"
        onChange={onChange}
      />,
    );

    const input = screen.getByLabelText("Invite emails");
    fireEvent.change(input, { target: { value: "teammate@example.com" } });

    expect(onChange).not.toHaveBeenCalled();

    const flushed = ref.current?.flush() ?? [];
    expect(flushed).toEqual(["teammate@example.com"]);
    expect(onChange).toHaveBeenCalledWith(["teammate@example.com"]);
  });

  it("unmount commits a valid draft so sidebar navigation keeps invitees", () => {
    const onChange = vi.fn();
    const { unmount } = render(
      <SetupInviteEmailsTagsInput
        value={["already@example.com"]}
        removeTagAriaLabel={(tag) => `Remove ${tag}`}
        inputAriaLabel="Invite emails"
        onChange={onChange}
      />,
    );

    const input = screen.getByLabelText("Invite emails");
    fireEvent.change(input, { target: { value: "new@example.com" } });
    unmount();

    expect(onChange).toHaveBeenCalledWith(["already@example.com", "new@example.com"]);
  });

  it("space commits a tag into the controlled value", () => {
    const onChange = vi.fn();
    render(
      <SetupInviteEmailsTagsInput
        value={[]}
        removeTagAriaLabel={(tag) => `Remove ${tag}`}
        inputAriaLabel="Invite emails"
        onChange={onChange}
      />,
    );

    const input = screen.getByLabelText("Invite emails");
    fireEvent.change(input, { target: { value: "a@example.com" } });
    fireEvent.keyDown(input, { key: " " });

    expect(onChange).toHaveBeenCalledWith(["a@example.com"]);
  });
});
