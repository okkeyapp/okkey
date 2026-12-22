import DOMPurify from "dompurify";
import { marked } from "marked";
import * as React from "react";

import { mutedSurfaceHoverBgImportantClassName } from "../../lib/input-like-control-classes.js";
import { cn } from "../../lib/utils.js";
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

function CodeBlockCopyIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
      {...props}
    >
      <path
        d="M4.66602 6.44499C4.66602 5.97344 4.85334 5.5212 5.18678 5.18776C5.52022 4.85432 5.97246 4.66699 6.44402 4.66699H12.2213C12.4548 4.66699 12.686 4.71298 12.9018 4.80233C13.1175 4.89169 13.3135 5.02265 13.4786 5.18776C13.6437 5.35286 13.7747 5.54886 13.864 5.76458C13.9534 5.9803 13.9993 6.2115 13.9993 6.44499V12.2223C13.9993 12.4558 13.9534 12.687 13.864 12.9027C13.7747 13.1185 13.6437 13.3145 13.4786 13.4796C13.3135 13.6447 13.1175 13.7756 12.9018 13.865C12.686 13.9543 12.4548 14.0003 12.2213 14.0003H6.44402C6.21053 14.0003 5.97932 13.9543 5.7636 13.865C5.54789 13.7756 5.35188 13.6447 5.18678 13.4796C5.02168 13.3145 4.89071 13.1185 4.80136 12.9027C4.71201 12.687 4.66602 12.4558 4.66602 12.2223V6.44499Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2.67467 11.158C2.47023 11.0415 2.30018 10.873 2.18172 10.6697C2.06325 10.4663 2.00057 10.2353 2 10V3.33333C2 2.6 2.6 2 3.33333 2H10C10.5 2 10.772 2.25667 11 2.66667"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CodeBlockCopySuccessIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
      {...props}
    >
      <path
        d="M4.66602 6.44499C4.66602 5.97344 4.85334 5.5212 5.18678 5.18776C5.52022 4.85432 5.97246 4.66699 6.44402 4.66699H12.2213C12.4548 4.66699 12.686 4.71298 12.9018 4.80233C13.1175 4.89169 13.3135 5.02265 13.4786 5.18776C13.6437 5.35286 13.7747 5.54886 13.864 5.76458C13.9534 5.9803 13.9993 6.2115 13.9993 6.44499V12.2223C13.9993 12.4558 13.9534 12.687 13.864 12.9027C13.7747 13.1185 13.6437 13.3145 13.4786 13.4796C13.3135 13.6447 13.1175 13.7756 12.9018 13.865C12.686 13.9543 12.4548 14.0003 12.2213 14.0003H6.44402C6.21053 14.0003 5.97932 13.9543 5.7636 13.865C5.54789 13.7756 5.35188 13.6447 5.18678 13.4796C5.02168 13.3145 4.89071 13.1185 4.80136 12.9027C4.71201 12.687 4.66602 12.4558 4.66602 12.2223V6.44499Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2.67467 11.158C2.47 11.0417 2.29977 10.8733 2.18127 10.6699C2.06277 10.4665 2.00023 10.2354 2 10V3.33333C2 2.6 2.6 2 3.33333 2H10C10.5 2 10.772 2.25667 11 2.66667"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M7.33398 9.33333L8.66732 10.6667L11.334 8"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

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
        "relative my-3 w-full max-w-full rounded-md first:mt-0 last:mb-0",
        surface === "additional" ? "bg-background" : "bg-muted",
      )}
    >
      <button
        type="button"
        tabIndex={-1}
        data-key-field-no-focus-ring=""
        className={cn(
          "absolute right-0 top-0 z-20 inline-flex size-8 items-center justify-center rounded-sm",
          "border border-transparent text-muted-foreground transition-[color,background-color,box-shadow,border-color]",
          "bg-secondary",
          // On secondary sections the code chrome is primary; match that by default.
          surface === "additional" && "!bg-background",
          // Same lift as secondary-section field hover (darker light / lighter dark).
          mutedSurfaceHoverBgImportantClassName,
          codeBlockCopyFocusBgClassName,
          "hover:text-foreground focus:text-foreground focus-visible:text-foreground",
          "focus:outline-none focus-visible:outline-none",
          "focus:!border-[color:var(--accent-active)] focus-visible:!border-[color:var(--accent-active)]",
          "focus:hover:!border-[color:var(--accent-active)] focus-visible:hover:!border-[color:var(--accent-active)]",
          "focus:!shadow-[0_0_0_2px_hsl(var(--accent)_/_var(--accent-ring-alpha))] focus-visible:!shadow-[0_0_0_2px_hsl(var(--accent)_/_var(--accent-ring-alpha))]",
          "focus:hover:!shadow-[0_0_0_2px_hsl(var(--accent)_/_var(--accent-ring-alpha))] focus-visible:hover:!shadow-[0_0_0_2px_hsl(var(--accent)_/_var(--accent-ring-alpha))]",
        )}
        aria-label={isCopied ? "Copied" : "Copy"}
        // Keep focus off the button so KeyField focus-within ring does not flash on the whole field.
        onMouseDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onClick={handleCopyClick}
      >
        {isCopied ? (
          <CodeBlockCopySuccessIcon className="size-4" />
        ) : (
          <CodeBlockCopyIcon className="size-4" />
        )}
      </button>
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

type DomPurifyLike = { sanitize: (dirty: string, config?: Record<string, unknown>) => string };

function resolveDomPurify(): DomPurifyLike | null {
  const root = DOMPurify as unknown as DomPurifyLike & {
    default?: DomPurifyLike | ((window: Window) => DomPurifyLike);
  };

  if (typeof root.sanitize === "function") {
    return root;
  }

  const nested = root.default;
  if (nested && typeof nested === "object" && typeof nested.sanitize === "function") {
    return nested;
  }

  // Some bundlers expose the window-bound factory as the default export.
  if (typeof nested === "function" && typeof window !== "undefined") {
    const bound = nested(window);
    if (bound && typeof bound.sanitize === "function") {
      return bound;
    }
  }

  if (typeof (DOMPurify as unknown) === "function" && typeof window !== "undefined") {
    const bound = (DOMPurify as unknown as (window: Window) => DomPurifyLike)(window);
    if (bound && typeof bound.sanitize === "function") {
      return bound;
    }
  }

  return null;
}

function escapePlainMarkdown(markdown: string): string {
  const escaped = markdown
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `<p>${escaped.replace(/\n/g, "<br>")}</p>`;
}

function sanitizeHtml(html: string): string {
  const purify = resolveDomPurify();
  if (!purify) {
    return escapePlainMarkdown(html);
  }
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
    return escapePlainMarkdown(markdown);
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
    "[&_p]:my-2",
    "[&_p:empty]:min-h-5",
    "[&_h1]:mb-2 [&_h1]:mt-5 [&_h1]:text-[20px] [&_h1]:font-semibold [&_h1]:leading-6",
    "[&_h2]:mb-2 [&_h2]:mt-5 [&_h2]:text-[17px] [&_h2]:font-semibold [&_h2]:leading-[22px]",
    "[&_h3]:mb-1.5 [&_h3]:mt-4 [&_h3]:text-[15px] [&_h3]:font-semibold [&_h3]:leading-5",
    "[&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-5",
    "[&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-5",
    "[&_li]:my-1 [&_li_p]:my-0",
    "[&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
    "[&_code]:rounded [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs",
    surface === "additional" ? "[&_code]:bg-background" : "[&_code]:bg-muted",
    "[&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2",
    "[&_mark]:rounded-sm [&_mark]:bg-primary [&_mark]:px-0.5 [&_mark]:text-primary-foreground",
    "[&>:first-child]:mt-0 [&>:last-child]:mb-0",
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
    <div
      // Nested focus (code-block copy / ScrollArea) must not light KeyField focus-within ring.
      data-key-field-no-focus-ring=""
      className={cn("markdown-html-preview", previewProseClassName(surface), className)}
    >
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
