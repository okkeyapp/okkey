import Highlight from "@tiptap/extension-highlight";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import Underline from "@tiptap/extension-underline";
import { posToDOMRect, type JSONContent } from "@tiptap/core";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import {
  Bold,
  Code,
  Highlighter,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  SquareCode,
  Strikethrough,
  Underline as UnderlineIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Markdown } from "tiptap-markdown";

import { Button, cn } from "@okkey/ui";

/** Persist highlight as `==text==` and restore via `<mark>` before TipTap DOM parse. */
const MarkdownHighlight = Highlight.extend({
  addStorage() {
    return {
      markdown: {
        serialize: { open: "==", close: "==", expelEnclosingWhitespace: true },
        parse: {
          updateDOM(element: HTMLElement) {
            element.innerHTML = element.innerHTML
              .replace(/==([^=\n]+)==/g, "<mark>$1</mark>")
              .replace(/\+\+([^\+\n]+)\+\+/g, "<u>$1</u>");
          },
        },
      },
    };
  },
});

/** Persist underline as `++text++` (parse handled together with highlight). */
const MarkdownUnderline = Underline.extend({
  addStorage() {
    return {
      markdown: {
        serialize: { open: "++", close: "++", expelEnclosingWhitespace: true },
        parse: {},
      },
    };
  },
});

export type MultilineRichTextEditorSurface = "primary" | "additional";

export type MultilineRichTextEditorProps = {
  value: string;
  onChange: (markdown: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  editable?: boolean;
  className?: string;
  /** KeyForm section surface — additional inverts code chrome for contrast. */
  surface?: MultilineRichTextEditorSurface;
};

type BlockStyle = "paragraph" | "h1" | "h2" | "h3";

/** Invisible placeholder so empty paragraphs survive markdown round-trips. */
const EMPTY_PARAGRAPH_MARK = "\u00a0";

type MarkdownStorage = {
  getMarkdown?: () => string;
  serializer?: { serialize: (content: unknown) => string };
};

function isEmptyParagraphText(text: string): boolean {
  return text.length === 0 || text === EMPTY_PARAGRAPH_MARK || text === "\u00A0";
}

/**
 * Turn runs of blank lines into nbsp-only paragraphs so markdown parsers
 * do not collapse consecutive empty blocks.
 */
export function encodeMarkdownBlankLines(markdown: string): string {
  if (!markdown) {
    return markdown;
  }
  return markdown.replace(/\n{2,}/g, (match) => {
    const emptyCount = match.length - 2;
    if (emptyCount <= 0) {
      return "\n\n";
    }
    const empties = Array.from({ length: emptyCount }, () => EMPTY_PARAGRAPH_MARK).join("\n\n");
    return `\n\n${empties}\n\n`;
  });
}

function patchEmptyParagraphsInJson(node: JSONContent): JSONContent {
  if (node.type === "paragraph") {
    const text = (node.content ?? []).map((child) => (child.text ?? "")).join("");
    if (!node.content || node.content.length === 0 || isEmptyParagraphText(text)) {
      return {
        type: "paragraph",
        content: [{ type: "text", text: EMPTY_PARAGRAPH_MARK }],
      };
    }
  }
  if (!node.content) {
    return node;
  }
  return {
    ...node,
    content: node.content.map(patchEmptyParagraphsInJson),
  };
}

function readMarkdown(editor: Editor): string {
  const storage = editor.storage as { markdown?: MarkdownStorage };
  const patched = patchEmptyParagraphsInJson(editor.getJSON());
  try {
    const doc = editor.schema.nodeFromJSON(patched);
    if (storage.markdown?.serializer?.serialize) {
      return storage.markdown.serializer.serialize(doc);
    }
  } catch {
    // Fall through to default getMarkdown.
  }
  return storage.markdown?.getMarkdown?.() ?? editor.getText();
}

function blockStyleLabel(style: BlockStyle): string {
  switch (style) {
    case "h1":
      return "Heading 1";
    case "h2":
      return "Heading 2";
    case "h3":
      return "Heading 3";
    default:
      return "Normal";
  }
}

function currentBlockStyle(editor: Editor): BlockStyle {
  if (editor.isActive("heading", { level: 1 })) return "h1";
  if (editor.isActive("heading", { level: 2 })) return "h2";
  if (editor.isActive("heading", { level: 3 })) return "h3";
  return "paragraph";
}

function applyBlockStyle(editor: Editor, style: BlockStyle) {
  const chain = editor.chain().focus();
  switch (style) {
    case "h1":
      chain.setHeading({ level: 1 }).run();
      break;
    case "h2":
      chain.setHeading({ level: 2 }).run();
      break;
    case "h3":
      chain.setHeading({ level: 3 }).run();
      break;
    default:
      chain.setParagraph().run();
      break;
  }
}

function MenuIconButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="iconSm"
      className={cn(
        "size-7 min-h-7 min-w-7 text-muted-foreground hover:text-foreground",
        active && "bg-secondary text-foreground",
      )}
      aria-label={label}
      aria-pressed={active}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function RichTextBubbleMenu({ editor }: { editor: Editor }) {
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);
  const blockMenuOpenRef = useRef(false);
  blockMenuOpenRef.current = blockMenuOpen;
  /** Frozen selection rect so BubbleMenu stays put while the block dropdown is open. */
  const anchorRectRef = useRef<DOMRect | null>(null);
  const style = currentBlockStyle(editor);

  const syncAnchorFromSelection = () => {
    const { from, to } = editor.state.selection;
    if (from === to) {
      if (!blockMenuOpenRef.current) {
        anchorRectRef.current = null;
      }
      return;
    }
    anchorRectRef.current = posToDOMRect(editor.view, from, to);
  };

  useEffect(() => {
    const onSelectionOrTrans = () => {
      if (blockMenuOpenRef.current) {
        return;
      }
      syncAnchorFromSelection();
    };
    editor.on("selectionUpdate", onSelectionOrTrans);
    editor.on("transaction", onSelectionOrTrans);
    syncAnchorFromSelection();
    return () => {
      editor.off("selectionUpdate", onSelectionOrTrans);
      editor.off("transaction", onSelectionOrTrans);
    };
  }, [editor]);

  useEffect(() => {
    if (!blockMenuOpen) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        return;
      }
      if (target.closest("[data-rich-text-block-menu]")) {
        return;
      }
      setBlockMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [blockMenuOpen]);

  const promptLink = () => {
    const previous = editor.getAttributes("link").href;
    const href = window.prompt("URL", typeof previous === "string" ? previous : "https://");
    if (href === null) {
      return;
    }
    const trimmed = href.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href: trimmed }).run();
  };

  const headingOptions: BlockStyle[] = ["h1", "h2", "h3"];

  return (
    <BubbleMenu
      editor={editor}
      options={{ placement: "top", offset: 8 }}
      getReferencedVirtualElement={() => {
        const rect = anchorRectRef.current;
        if (!rect) {
          return null;
        }
        return {
          getBoundingClientRect: () => rect,
          getClientRects: () => [rect] as unknown as DOMRectList,
        };
      }}
      shouldShow={({ from, to }) => {
        if (blockMenuOpenRef.current) {
          return true;
        }
        return from !== to;
      }}
      className={cn(
        "flex items-center gap-0.5 rounded-lg border border-border bg-popover p-1",
        "shadow-[0_4px_16px_hsl(var(--shadow)/0.1),0_0_0_1px_hsl(var(--shadow)/0.05)]",
        "dark:shadow-[0_8px_28px_rgba(0,0,0,0.45),0_0_0_3px_rgba(255,255,255,0.1)]",
      )}
    >
      <div className="relative" data-rich-text-block-menu>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-xs font-medium text-foreground"
          aria-expanded={blockMenuOpen}
          aria-haspopup="menu"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (!blockMenuOpen) {
              syncAnchorFromSelection();
            }
            setBlockMenuOpen((open) => !open);
          }}
        >
          {blockStyleLabel(style)}
          <span aria-hidden className="text-muted-foreground">
            ▾
          </span>
        </Button>
        {blockMenuOpen ? (
          <div
            role="menu"
            className={cn(
              "absolute left-0 top-full z-50 mt-1 min-w-[10rem] rounded-md border border-border bg-popover p-1 text-popover-foreground",
              "shadow-[0_4px_16px_hsl(var(--shadow)/0.1),0_0_0_1px_hsl(var(--shadow)/0.05)]",
              "dark:shadow-[0_8px_28px_rgba(0,0,0,0.45),0_0_0_3px_rgba(255,255,255,0.1)]",
            )}
          >
            <button
              type="button"
              role="menuitem"
              className={cn(
                "flex w-full cursor-default select-none items-center rounded-sm px-2 py-1.5 text-sm outline-none",
                "hover:bg-secondary",
                style === "paragraph" && "bg-secondary",
              )}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                applyBlockStyle(editor, "paragraph");
                setBlockMenuOpen(false);
              }}
            >
              {blockStyleLabel("paragraph")}
            </button>
            <div className="-mx-1 my-1 h-px bg-border" role="separator" />
            {headingOptions.map((option) => (
              <button
                key={option}
                type="button"
                role="menuitem"
                className={cn(
                  "flex w-full cursor-default select-none items-center rounded-sm px-2 py-1.5 text-sm outline-none",
                  "hover:bg-secondary",
                  style === option && "bg-secondary",
                )}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  applyBlockStyle(editor, option);
                  setBlockMenuOpen(false);
                }}
              >
                {blockStyleLabel(option)}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />

      <MenuIconButton
        label="Bold"
        active={editor.isActive("bold")}
        onClick={() => editor.chain().focus().toggleBold().run()}
      >
        <Bold className="size-3.5" />
      </MenuIconButton>
      <MenuIconButton
        label="Italic"
        active={editor.isActive("italic")}
        onClick={() => editor.chain().focus().toggleItalic().run()}
      >
        <Italic className="size-3.5" />
      </MenuIconButton>
      <MenuIconButton
        label="Strikethrough"
        active={editor.isActive("strike")}
        onClick={() => editor.chain().focus().toggleStrike().run()}
      >
        <Strikethrough className="size-3.5" />
      </MenuIconButton>
      <MenuIconButton
        label="Underline"
        active={editor.isActive("underline")}
        onClick={() => editor.chain().focus().toggleUnderline().run()}
      >
        <UnderlineIcon className="size-3.5" />
      </MenuIconButton>

      <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />

      <MenuIconButton
        label="Bulleted list"
        active={editor.isActive("bulletList")}
        onClick={() => editor.chain().focus().toggleBulletList().run()}
      >
        <List className="size-3.5" />
      </MenuIconButton>
      <MenuIconButton
        label="Numbered list"
        active={editor.isActive("orderedList")}
        onClick={() => editor.chain().focus().toggleOrderedList().run()}
      >
        <ListOrdered className="size-3.5" />
      </MenuIconButton>

      <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />

      <MenuIconButton label="Link" active={editor.isActive("link")} onClick={promptLink}>
        <Link2 className="size-3.5" />
      </MenuIconButton>
      <MenuIconButton
        label="Highlight"
        active={editor.isActive("highlight")}
        onClick={() => editor.chain().focus().toggleHighlight().run()}
      >
        <Highlighter className="size-3.5" />
      </MenuIconButton>
      <MenuIconButton
        label="Inline code"
        active={editor.isActive("code")}
        onClick={() => editor.chain().focus().toggleCode().run()}
      >
        <Code className="size-3.5" />
      </MenuIconButton>
      <MenuIconButton
        label="Code block"
        active={editor.isActive("codeBlock")}
        onClick={() => editor.chain().focus().toggleCodeBlock().run()}
      >
        <SquareCode className="size-3.5" />
      </MenuIconButton>
      <MenuIconButton
        label="Blockquote"
        active={editor.isActive("blockquote")}
        onClick={() => editor.chain().focus().toggleBlockquote().run()}
      >
        <Quote className="size-3.5" />
      </MenuIconButton>
    </BubbleMenu>
  );
}

/**
 * Web-only TipTap multiline editor. Stores markdown via tiptap-markdown.
 */
export function MultilineRichTextEditor({
  value,
  onChange,
  placeholder,
  autoFocus = false,
  editable = true,
  className,
  surface = "primary",
}: MultilineRichTextEditorProps) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const lastEmittedRef = useRef(value);

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        codeBlock: {},
      }),
      MarkdownUnderline,
      MarkdownHighlight.configure({
        multicolor: false,
        HTMLAttributes: {
          class: "rounded-sm bg-primary px-0.5 text-primary-foreground",
        },
      }),
      Link.configure({
        openOnClick: false,
        autolink: true,
        defaultProtocol: "https",
      }),
      Placeholder.configure({
        placeholder: placeholder ?? "",
      }),
      Markdown.configure({
        html: false,
        tightLists: true,
        bulletListMarker: "-",
        linkify: false,
        breaks: false,
        transformPastedText: true,
        transformCopiedText: true,
      }),
    ],
    content: encodeMarkdownBlankLines(value || ""),
    editable,
    editorProps: {
      handleDOMEvents: {
        // openOnClick:false only skips window.open; browser still follows <a href>.
        click: (_view, event) => {
          const target = event.target;
          if (target instanceof Element && target.closest("a")) {
            event.preventDefault();
          }
          return false;
        },
        auxclick: (_view, event) => {
          const target = event.target;
          if (target instanceof Element && target.closest("a")) {
            event.preventDefault();
          }
          return false;
        },
      },
      attributes: {
        class: cn(
          "min-h-10 w-full min-w-0 outline-none",
          "prose-sm max-w-none text-base leading-5 text-foreground md:text-sm",
          "[&_p]:my-1 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0",
          "[&_p:empty]:min-h-5",
          "[&_h1]:mb-1 [&_h1]:mt-2 [&_h1]:text-[20px] [&_h1]:font-semibold [&_h1]:leading-6",
          "[&_h2]:mb-1 [&_h2]:mt-2 [&_h2]:text-[17px] [&_h2]:font-semibold [&_h2]:leading-[22px]",
          "[&_h3]:mb-1 [&_h3]:mt-2 [&_h3]:text-[15px] [&_h3]:font-semibold [&_h3]:leading-5",
          "[&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-5",
          "[&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-5",
          "[&_blockquote]:my-1 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
          "[&_pre]:my-1 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:p-2 [&_pre]:font-mono [&_pre]:text-xs",
          "[&_code]:rounded [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs",
          "[&_pre_code]:bg-transparent [&_pre_code]:p-0",
          "[&_a]:cursor-text [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2",
          "[&_mark]:rounded-sm [&_mark]:bg-primary [&_mark]:px-0.5 [&_mark]:text-primary-foreground",
          "[&_.is-editor-empty:first-child::before]:pointer-events-none [&_.is-editor-empty:first-child::before]:float-left [&_.is-editor-empty:first-child::before]:h-0 [&_.is-editor-empty:first-child::before]:text-muted-foreground [&_.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]",
        ),
      },
    },
    onUpdate: ({ editor: current }) => {
      const markdown = readMarkdown(current);
      lastEmittedRef.current = markdown;
      onChangeRef.current(markdown);
    },
  });

  useEffect(() => {
    if (!editor) {
      return;
    }
    editor.setEditable(editable);
  }, [editable, editor]);

  useEffect(() => {
    if (!editor) {
      return;
    }
    if (value === lastEmittedRef.current) {
      return;
    }
    lastEmittedRef.current = value;
    editor.commands.setContent(encodeMarkdownBlankLines(value || ""), { emitUpdate: false });
  }, [editor, value]);

  useEffect(() => {
    if (!editor || !autoFocus || !editable) {
      return;
    }
    editor.commands.focus("end");
  }, [autoFocus, editable, editor]);

  if (!editor) {
    return null;
  }

  return (
    <div
      className={cn(
        "min-w-0",
        surface === "additional"
          ? "[&_pre]:bg-background [&_code]:bg-background [&_pre_code]:bg-transparent"
          : "[&_pre]:bg-muted [&_code]:bg-muted [&_pre_code]:bg-transparent",
        className,
      )}
    >
      {editable ? <RichTextBubbleMenu editor={editor} /> : null}
      <EditorContent editor={editor} />
    </div>
  );
}
