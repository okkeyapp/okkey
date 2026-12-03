/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  extractPrePlainText,
  markdownToSafeHtml,
  MarkdownHtmlPreview,
  preprocessRichMarkdown,
  splitHtmlByPreBlocks,
} from "./markdown-html-preview.js";

describe("preprocessRichMarkdown", () => {
  it("converts highlight and underline markers", () => {
    expect(preprocessRichMarkdown("==hi== and ++u++")).toBe("<mark>hi</mark> and <u>u</u>");
  });
});

describe("markdownToSafeHtml", () => {
  it("renders bold, heading, and link", () => {
    const html = markdownToSafeHtml("## Title\n\n**bold** and [okkey](https://okkey.app)");
    expect(html).toContain("<h2");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('href="https://okkey.app"');
    expect(html).toContain("okkey");
  });

  it("strips script and event handlers", () => {
    const html = markdownToSafeHtml('<img src=x onerror="alert(1)"><script>alert(1)</script>**ok**');
    expect(html).not.toContain("script");
    expect(html).not.toContain("onerror");
    expect(html).toContain("<strong>ok</strong>");
  });

  it("keeps mark and underline after preprocess", () => {
    const html = markdownToSafeHtml("==hl== ++under++");
    expect(html).toContain("<mark>hl</mark>");
    expect(html).toContain("<u>under</u>");
  });

  it("preserves consecutive blank lines as paragraphs", () => {
    const html = markdownToSafeHtml("a\n\n\n\nb");
    expect(html).toContain("<p>a</p>");
    expect(html).toContain("<p>b</p>");
    expect((html.match(/<p>/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});

describe("splitHtmlByPreBlocks", () => {
  it("isolates pre blocks for ScrollArea wrapping", () => {
    const segments = splitHtmlByPreBlocks("<p>a</p><pre><code>long</code></pre><p>b</p>");
    expect(segments).toEqual([
      { type: "html", html: "<p>a</p>" },
      { type: "pre", html: "<pre><code>long</code></pre>" },
      { type: "html", html: "<p>b</p>" },
    ]);
  });
});

describe("extractPrePlainText", () => {
  it("returns code text without tags", () => {
    expect(extractPrePlainText("<pre><code>const x = 1;\n</code></pre>")).toBe("const x = 1;\n");
  });
});

describe("MarkdownHtmlPreview", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("renders sanitized HTML for markdown content", () => {
    const { container } = render(<MarkdownHtmlPreview markdown="**Hello**" />);
    expect(container.querySelector("strong")?.textContent).toBe("Hello");
  });

  it("renders nothing for blank markdown", () => {
    const { container } = render(<MarkdownHtmlPreview markdown="   " />);
    expect(container.firstChild).toBeNull();
  });

  it("wraps code blocks in ScrollArea instead of native overflow", () => {
    const { container } = render(
      <MarkdownHtmlPreview markdown={"```\n" + "x".repeat(80) + "\n```"} />,
    );
    expect(container.querySelector("[data-radix-scroll-area-viewport]")).not.toBeNull();
    expect(container.querySelector("pre")).not.toBeNull();
  });

  it("copies code block text and shows success icon for 3s", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    vi.useFakeTimers();

    const { getByRole } = render(
      <MarkdownHtmlPreview markdown={"```\nconst answer = 42;\n```"} />,
    );
    const copyButton = getByRole("button", { name: "Copy" });
    await act(async () => {
      fireEvent.click(copyButton);
    });

    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("const answer = 42;"));
    expect(getByRole("button", { name: "Copied" })).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(getByRole("button", { name: "Copy" })).toBeTruthy();
  });
});
