import { cn, inputLikeControlClassName } from "@okkey/ui";
import {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type SVGProps,
} from "react";

type SetupInviteEmailsTagsInputProps = {
  value: readonly string[];
  disabled?: boolean;
  placeholder?: string;
  removeTagAriaLabel: (tag: string) => string;
  inputAriaLabel: string;
  onChange: (emails: string[]) => void;
};

/** Imperative flush so the wizard can commit an in-progress draft before leaving the step. */
export type SetupInviteEmailsTagsInputHandle = {
  /** Commit any draft tokens into the parent value and return the merged list. */
  flush: () => string[];
};

function XIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      {...props}
    >
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

/** Same practical check as auth / sales request (`isValidEmail`). */
function isValidInviteEmail(email: string): boolean {
  return email.length > 0 && email.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function normalizeInviteEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

function splitDraftTokens(raw: string): string[] {
  return raw
    .split(/[\s,;]+/)
    .map((part) => normalizeInviteEmail(part))
    .filter((part) => isValidInviteEmail(part));
}

function mergeEmailTokens(current: readonly string[], raw: string): string[] {
  const next = [...current];
  for (const token of splitDraftTokens(raw)) {
    if (!next.includes(token)) {
      next.push(token);
    }
  }
  return next;
}

function emailListsEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((item, index) => item === right[index]);
}

/**
 * Tag-style invite email entry modeled on {@link FileExtensionTagsInput}
 * (space/comma commits a label chip).
 *
 * The draft must be flushed before the Workspace step unmounts — Finish runs later
 * when this input is already gone, so an uncommitted draft would otherwise be lost.
 */
const SetupInviteEmailsTagsInput = forwardRef<
  SetupInviteEmailsTagsInputHandle,
  SetupInviteEmailsTagsInputProps
>(function SetupInviteEmailsTagsInput(
  {
    value,
    disabled = false,
    placeholder,
    removeTagAriaLabel,
    inputAriaLabel,
    onChange,
  },
  ref,
) {
  const inputId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [localEmails, setLocalEmails] = useState<string[]>(() => [...value]);
  const [draft, setDraft] = useState("");
  const localEmailsRef = useRef(localEmails);
  const draftRef = useRef(draft);
  const onChangeRef = useRef(onChange);
  localEmailsRef.current = localEmails;
  draftRef.current = draft;
  onChangeRef.current = onChange;

  useEffect(() => {
    setLocalEmails((prev) => (emailListsEqual(prev, value) ? prev : [...value]));
  }, [value]);

  const commitToParent = (emails: readonly string[]) => {
    onChange([...emails]);
  };

  const flushDraft = (): string[] => {
    const current = localEmailsRef.current;
    const raw = draftRef.current;
    const nextEmails = raw.trim() ? mergeEmailTokens(current, raw) : [...current];
    setLocalEmails(nextEmails);
    setDraft("");
    draftRef.current = "";
    localEmailsRef.current = nextEmails;
    onChangeRef.current(nextEmails);
    return nextEmails;
  };

  useImperativeHandle(ref, () => ({ flush: flushDraft }), []);

  // If the Workspace step unmounts while a valid address is still in the draft
  // (Continue / sidebar nav), commit it so Finish can still send invitations.
  useEffect(() => {
    return () => {
      const raw = draftRef.current;
      if (!raw.trim()) {
        return;
      }
      const nextEmails = mergeEmailTokens(localEmailsRef.current, raw);
      onChangeRef.current(nextEmails);
    };
  }, []);

  const handleContainerBlur = (event: FocusEvent<HTMLDivElement>) => {
    const nextTarget = event.relatedTarget as Node | null;
    if (containerRef.current?.contains(nextTarget)) {
      return;
    }

    if (!draft.trim()) {
      return;
    }

    const nextEmails = mergeEmailTokens(localEmails, draft);
    setLocalEmails(nextEmails);
    // Drop invalid leftover draft on blur; only committed emails are kept.
    setDraft("");
    commitToParent(nextEmails);
  };

  const handleTokenSeparatorKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!draft.trim()) {
      if (event.key === "Backspace" && localEmails.length > 0) {
        event.preventDefault();
        const next = localEmails.slice(0, -1);
        setLocalEmails(next);
        commitToParent(next);
      }
      return;
    }

    if (event.key === " " || event.key === "," || event.key === ";" || event.key === "Enter" || event.key === "Tab") {
      const extracted = splitDraftTokens(draft);
      if (extracted.length === 0) {
        // Incomplete / invalid token — keep draft so the user can finish typing.
        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
        }
        return;
      }
      event.preventDefault();
      const next = mergeEmailTokens(localEmails, draft);
      setLocalEmails(next);
      setDraft("");
      commitToParent(next);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  };

  const removeTag = (tag: string) => {
    const next = localEmails.filter((item) => item !== tag);
    setLocalEmails(next);
    commitToParent(next);
  };

  return (
    <div
      ref={containerRef}
      className={cn(
        inputLikeControlClassName,
        "!h-auto min-h-9 py-[3px]",
        localEmails.length === 0 ? "px-3" : "px-[3px]",
        "flex w-full cursor-text items-center text-left normal-case",
        disabled && "cursor-not-allowed opacity-50",
      )}
      onBlur={handleContainerBlur}
      onClick={() => {
        if (!disabled) {
          inputRef.current?.focus();
        }
      }}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-wrap content-center items-center gap-1 overflow-x-hidden overflow-y-visible">
        {localEmails.map((tag) => (
          <span
            key={tag}
            className="box-border inline-flex min-h-[28px] min-w-0 max-w-full items-center gap-0.5 rounded-[6px] bg-secondary py-0.5 pl-2 pr-1 text-xs font-medium leading-normal text-secondary-foreground normal-case"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <span className="min-w-0 max-w-full break-words leading-snug">{tag}</span>
            {!disabled ? (
              <button
                type="button"
                aria-label={removeTagAriaLabel(tag)}
                className={cn(
                  "inline-flex size-[22px] shrink-0 items-center justify-center rounded-[6px] text-secondary-foreground outline-none",
                  "hover:bg-secondary-foreground/15 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                )}
                onPointerDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onClick={(event) => {
                  event.stopPropagation();
                  removeTag(tag);
                  inputRef.current?.focus();
                }}
              >
                <XIcon className="size-3.5" />
              </button>
            ) : null}
          </span>
        ))}
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          inputMode="email"
          autoComplete="off"
          disabled={disabled}
          value={draft}
          placeholder={localEmails.length === 0 ? placeholder : undefined}
          aria-label={inputAriaLabel}
          className="min-w-[4rem] flex-1 border-0 bg-transparent p-0 text-base text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed md:text-sm"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleTokenSeparatorKey}
        />
      </div>
    </div>
  );
});

export default SetupInviteEmailsTagsInput;
