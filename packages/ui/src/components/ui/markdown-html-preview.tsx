import DOMPurify from "dompurify";
import { marked } from "marked";
import * as React from "react";

import { mutedSurfaceHoverBgImportantClassName } from "../../lib/input-like-control-classes.js";
import { cn } from "../../lib/utils.js";
import { Button } from "./button.js";
import { KeyFieldCopyIcon, KeyFieldCopySuccessIcon } from "./key-field.js";
import { ScrollArea } from "./scroll-area.js";

/** Focus fills match secondary-section hover (must stay static for Tailwind). */
const codeBlockCopyFocusBgClassName = cn(
  "focus:!bg-[color-mix(in_srgb,hsl(var(--border))_90%,hsl(var(--secondary))_10%)]",
  "dark:focus:!bg-[color-mix(in_hsl,hsl(var(--secondary))_93%,hsl(var(--foreground))_7%)]",
  "focus-visible:!bg-[color-mix(in_srgb,hsl(var(--border))_90%,hsl(var(--secondary))_10%)]",
  "dark:focus-visible:!bg-[color-mix(in_hsl,hsl(var(--secondary))_93%,hsl(var(--foreground))_7%)]",
  "focus:hover:!bg-[color-mix(in_srgb,hsl(var(--border))_90%,hsl(var(--secondary))_10%)]",
  "dark:focus:hover:!bg-[color-mix(in_hsl,hsl(var(--secondary))_93%,hsl(var(--foreground))_7%)]",
  "focus-visible:hover:!bg-[color-mix(in_srgb,hsl(var(--border))_90%,hsl(var(--secondary))_10%)]",
  "dark:focus-visible:hover:!bg-[color-mix(in_hsl,hsl(var(--secondary))_93%,hsl(var(--foreground))_7%)]",
);

const CODE_BLOCK_COPY_RESET_MS = 3000;

/** Matches KeyForm section surfaces — additional (gray) needs inverted code chrome. */
export type MarkdownHtmlPreviewSurface = "primary" | "additional";

/** Plain text from a sanitized `<pre>…</pre>` segment for clipboard copy. */
export function extractPrePlainText(preHtml: string): string {
  if (typeof document === "undefined") {
    return "";
  }
  const template = document.createElement("template");
  template.innerHTML = preHtml;
  return template.content.textContent ?? "";
}

function MarkdownCodeBlock({
  html,
  surface,
}: {
  html: string;
  surface: MarkdownHtmlPreviewSurface;
}) {
  const [isCopied, setIsCopied] = React.useState(false);
  const copyResetTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const plainText = React.useMemo(() => extractPrePlainText(html), [html]);

  React.useEffect(() => {
    return () => {
      if (copyResetTimeoutRef.current) {
        clearTimeout(copyResetTimeoutRef.current);
      }
    };
  }, []);

  async function handleCopyClick(event: React.MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (!plainText) {
      return;
    }

    await navigator.clipboard.writeText(plainText);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("okkey:sensitive-clipboard", { detail: { text: plainText } }),
      );
    }
    setIsCopied(true);
    if (copyResetTimeoutRef.current) {
      clearTimeout(copyResetTimeoutRef.current);
    }
    copyResetTimeoutRef.current = setTimeout(() => {
      setIsCopied(false);
      copyResetTimeoutRef.current = null;
    }, CODE_BLOCK_COPY_RESET_MS);
  }

  return (
    <div
      className={cn(
        "relative my-1 w-full max-w-full rounded-md",
        surface === "additional" ? "bg-background" : "bg-muted",
      )}
    >
      <Button
        type="button"
        variant="secondary"
        size="iconSm"
        className={cn(
          "absolute right-0 top-0 z-20 border border-transparent text-muted-foreground",
          // On secondary sections the code chrome is primary; match that by default.
          surface === "additional" && "!bg-background",
          // Same lift as secondary-section field hover (darker light / lighter dark).
          mutedSurfaceHoverBgImportantClassName,
          codeBlockCopyFocusBgClassName,
          "hover:text-foreground focus:text-foreground focus-visible:text-foreground",
          "focus:!border-[color:var(--accent-active)] focus-visible:!border-[color:var(--accent-active)]",
          "focus:hover:!border-[color:var(--accent-active)] focus-visible:hover:!border-[color:var(--accent-active)]",
          "focus:!shadow-[0_0_0_2px_hsl(var(--accent)_/_var(--accent-ring-alpha))] focus-visible:!shadow-[0_0_0_2px_hsl(var(--accent)_/_var(--accent-ring-alpha))]",
          "focus:hover:!shadow-[0_0_0_2px_hsl(var(--accent)_/_var(--accent-ring-alpha))] focus-visible:hover:!shadow-[0_0_0_2px_hsl(var(--accent)_/_var(--accent-ring-alpha))]",
        )}
        aria-label={isCopied ? "Copied" : "Copy"}
        onClick={handleCopyClick}
      >
        {isCopied ? (
          <KeyFieldCopySuccessIcon className="size-4" />
        ) : (
          <KeyFieldCopyIcon className="size-4" />
        )}
      </Button>
      <ScrollArea className="w-full max-w-full">
        <div
          className={cn(
            "w-max min-w-full p-2 pr-10 font-mono text-xs",
            "[&_pre]:m-0 [&_pre]:overflow-visible [&_pre]:bg-transparent [&_pre]:p-0",
            "[&_code]:bg-transparent [&_code]:p-0",
          )}
          // Sanitized via DOMPurify allowlist above.
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </ScrollArea>
    </div>
  );
}

const ALLOWED_TAGS = [
  "p",
  "br",
  "h1",
  "h2",
  "h3",
  "strong",
  "b",
  "em",
  "i",
  "s",
  "del",
  "u",
  "a",
  "ul",
  "ol",
  "li",
  "code",
  "pre",
  "blockquote",
  "mark",
  "span",
] as const;

const ALLOWED_ATTR = ["href", "title", "target", "rel", "class"] as const;

marked.setOptions({
  gfm: true,
  breaks: false,
});

/**
 * TipTap / common markdown dialects emit `==highlight==` and `++underline++`.
 * Convert those before marked so preview matches the editor.
 */
export function preprocessRichMarkdown(markdown: string): string {
  return markdown
    .replace(/==([^=\n]+)==/g, "<mark>$1</mark>")
    .replace(/\+\+([^\+\n]+)\+\+/g, "<u>$1</u>");
}

/**
 * Preserve consecutive blank lines as nbsp paragraphs so marked does not collapse them.
 */
function encodeMarkdownBlankLines(markdown: string): string {
  if (!markdown) {
    return markdown;
  }
  return markdown.replace(/\n{2,}/g, (match) => {
    const emptyCount = match.length - 2;
    if (emptyCount <= 0) {
      return "\n\n";
    }
    const empties = Array.from({ length: emptyCount }, () => "\u00a0").join("\n\n");
    return `\n\n${empties}\n\n`;
  });
}

function sanitizeHtml(html: string): string {
  const purify =
    typeof DOMPurify.sanitize === "function"
      ? DOMPurify
      : (DOMPurify as unknown as { default: typeof DOMPurify }).default;
  return purify.sanitize(html, {
    ALLOWED_TAGS: [...ALLOWED_TAGS],
    ALLOWED_ATTR: [...ALLOWED_ATTR],
    ALLOW_DATA_ATTR: false,
  });
}

export function markdownToSafeHtml(markdown: string): string {
  try {
    const source = preprocessRichMarkdown(encodeMarkdownBlankLines(markdown));
    const raw = marked.parse(source, { async: false });
    const html = typeof raw === "string" ? raw : "";
    return sanitizeHtml(html);
  } catch {
    // Fail closed to escaped plain text rather than crashing the item card.
    const escaped = markdown
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    return sanitizeHtml(`<p>${escaped.replace(/\n/g, "<br>")}</p>`);
  }
}

export type MarkdownHtmlPreviewProps = {
  markdown: string;
  className?: string;
  /** KeyForm section surface — additional (secondary) inverts code chrome for contrast. */
  surface?: MarkdownHtmlPreviewSurface;
};

type HtmlSegment =
  | { type: "html"; html: string }
  | { type: "pre"; html: string };

/** Split sanitized HTML so `<pre>` blocks can use ScrollArea instead of native overflow. */
export function splitHtmlByPreBlocks(html: string): HtmlSegment[] {
  const segments: HtmlSegment[] = [];
  const re = /<pre\b[^>]*>[\s\S]*?<\/pre>/gi;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: "html", html: html.slice(lastIndex, match.index) });
    }
    segments.push({ type: "pre", html: match[0] });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < html.length) {
    segments.push({ type: "html", html: html.slice(lastIndex) });
  }
  return segments;
}

function previewProseClassName(surface: MarkdownHtmlPreviewSurface): string {
  return cn(
    "min-w-0 text-sm leading-5 text-foreground",
    "[&_p]:my-1 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0",
    "[&_p:empty]:min-h-5",
    "[&_h1]:mb-1 [&_h1]:mt-2 [&_h1]:text-[20px] [&_h1]:font-semibold [&_h1]:leading-6",
    "[&_h2]:mb-1 [&_h2]:mt-2 [&_h2]:text-[17px] [&_h2]:font-semibold [&_h2]:leading-[22px]",
    "[&_h3]:mb-1 [&_h3]:mt-2 [&_h3]:text-[15px] [&_h3]:font-semibold [&_h3]:leading-5",
    "[&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-5",
    "[&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-5",
    "[&_li]:my-0.5",
    "[&_blockquote]:my-1 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
    "[&_code]:rounded [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs",
    surface === "additional" ? "[&_code]:bg-background" : "[&_code]:bg-muted",
    "[&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2",
    "[&_mark]:rounded-sm [&_mark]:bg-primary [&_mark]:px-0.5 [&_mark]:text-primary-foreground",
    "[&_u]:underline",
  );
}

/**
 * Lightweight sanitized markdown → HTML preview (no TipTap).
 * Used for multiline rich-text view mode on web and extension.
 */
export function MarkdownHtmlPreview({
  markdown,
  className,
  surface = "primary",
}: MarkdownHtmlPreviewProps) {
  const html = React.useMemo(() => markdownToSafeHtml(markdown), [markdown]);
  const segments = React.useMemo(() => splitHtmlByPreBlocks(html), [html]);

  // Keep nbsp-only blank paragraphs; hide true emptiness / whitespace-only.
  if (markdown.replace(/\u00a0/g, "").trim().length === 0 && !markdown.includes("\u00a0")) {
    return null;
  }

  return (
    <div className={cn("markdown-html-preview", previewProseClassName(surface), className)}>
      {segments.map((segment, index) =>
        segment.type === "pre" ? (
          <MarkdownCodeBlock key={`pre-${index}`} html={segment.html} surface={surface} />
        ) : segment.html ? (
          <div
            key={`html-${index}`}
            // Sanitized via DOMPurify allowlist above.
            dangerouslySetInnerHTML={{ __html: segment.html }}
          />
        ) : null,
      )}
    </div>
  );
}
