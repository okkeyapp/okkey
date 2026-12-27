import * as React from "react";
import type { Locale } from "date-fns";

import type { KeyFieldValueTransformContext } from "../../lib/key-field-value-transform.js";
import { cn } from "../../lib/utils.js";
import {
  keyFormFieldSurfaceErrorRingClassName,
  keyFormFieldSurfaceFocusRingClassName,
  keyFormFieldSurfaceTransitionClassName,
} from "../../lib/input-like-control-classes.js";
import {
  keyFieldSurfaceRoundingClassName,
  type KeyFieldSurfaceRounding,
} from "../../lib/key-field-surface-rounding.js";
import { isKeyFieldDatePickerInteractionTarget } from "../../lib/key-field-date-picker.js";
import {
  formatKeyFieldAddressCopyValue,
  parseKeyFieldAddressValue,
} from "../../lib/key-field-address.js";
import {
  defaultKeyFieldFileUploadConstraints,
  isKeyFieldFileImageMimeType,
  parseKeyFieldFileValue,
  resolveKeyFieldFileMimeType,
  type KeyFieldFileUploadConstraints,
  type KeyFieldFileUploadHintLabels,
  type KeyFieldFileValue,
} from "../../lib/key-field-file.js";
import { parseKeyFieldRecoveryCodesValue } from "../../lib/key-field-recovery-codes.js";
import { Button } from "./button.js";
import { KeyFieldAddressInput } from "./key-field-address-input.js";
import { KeyFieldDateInput } from "./key-field-date-input.js";
import { KeyFieldDatePickerPanel } from "./key-field-date-picker-panel.js";
import { KeyFieldPortaledOverlay } from "./key-field-portaled-overlay.js";
import {
  KeyFieldFileInput,
  KeyFieldFileView,
  type KeyFieldFileUploadHandler,
} from "./key-field-file-control.js";
import { KeyFieldFileLightbox } from "./key-field-file-lightbox.js";
import { KeyFieldRecoveryCodesInput } from "./key-field-recovery-codes-input.js";
import {
  KeyFieldRecoveryCodesChecklistView,
  KeyFieldRecoveryCodesConcealedView,
} from "./key-field-recovery-codes-view.js";
import { ScrollArea } from "./scroll-area.js";

export type KeyFormMode = "view" | "edit";

export type { KeyFieldValueTransformContext } from "../../lib/key-field-value-transform.js";

export type KeyFieldTypeOption = {
  id: string;
  label: string;
  description?: string;
  group?: "general" | "secret" | "file";
};

export const keyFieldTypeOptions: readonly KeyFieldTypeOption[] = [
  { id: "text", label: "Text", group: "general" },
  { id: "email", label: "Email", group: "general" },
  { id: "phone", label: "Phone", group: "general" },
  { id: "address", label: "Address", group: "general" },
  { id: "date", label: "Date", group: "general" },
  { id: "url", label: "Website URL", group: "general" },
  { id: "select", label: "Select", group: "general" },
  { id: "multiline-text", label: "Multiline text", group: "general" },
  { id: "secret", label: "Secret", group: "secret" },
  { id: "totp", label: "Totp", group: "secret" },
  { id: "recovery-codes", label: "Recovery codes", group: "secret" },
  { id: "file", label: "File", group: "file" },
  { id: "item", label: "Item", group: "file" },
];

function PencilIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
      {...props}
    >
      <path
        d="M2.33337 11.6667H4.66671L10.7917 5.54168C10.9449 5.38847 11.0664 5.20659 11.1494 5.00641C11.2323 4.80623 11.275 4.59168 11.275 4.37501C11.275 4.15834 11.2323 3.9438 11.1494 3.74362C11.0664 3.54344 10.9449 3.36156 10.7917 3.20835C10.6385 3.05514 10.4566 2.93361 10.2564 2.85069C10.0563 2.76777 9.84171 2.7251 9.62504 2.7251C9.40837 2.7251 9.19382 2.76777 8.99365 2.85069C8.79347 2.93361 8.61158 3.05514 8.45837 3.20835L2.33337 9.33335V11.6667Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M7.875 3.79175L10.2083 6.12508"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function GripIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
      <circle cx="9" cy="5" r="1.4" />
      <circle cx="15" cy="5" r="1.4" />
      <circle cx="9" cy="12" r="1.4" />
      <circle cx="15" cy="12" r="1.4" />
      <circle cx="9" cy="19" r="1.4" />
      <circle cx="15" cy="19" r="1.4" />
    </svg>
  );
}

export function KeyFieldCopyIcon(props: React.SVGProps<SVGSVGElement>) {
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

export function KeyFieldCopySuccessIcon(props: React.SVGProps<SVGSVGElement>) {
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

function OpenFileIcon(props: React.SVGProps<SVGSVGElement>) {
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
        d="M9.33341 1.33325V3.99992C9.33341 4.35354 9.47389 4.69268 9.72394 4.94273C9.97399 5.19278 10.3131 5.33325 10.6667 5.33325H13.3334M10.0001 1.33325H4.00008C3.64646 1.33325 3.30732 1.47373 3.05727 1.72378C2.80722 1.97382 2.66675 2.31296 2.66675 2.66659V13.3333C2.66675 13.6869 2.80722 14.026 3.05727 14.2761C3.30732 14.5261 3.64646 14.6666 4.00008 14.6666H12.0001C12.3537 14.6666 12.6928 14.5261 12.9429 14.2761C13.1929 14.026 13.3334 13.6869 13.3334 13.3333V4.66659L10.0001 1.33325Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Matches field `border-border` so the chip reads on white/card section hover fills. */
const keyFieldOverlayActionBgClassName = "bg-border";

const keyFieldOverlayActionClassName = cn(
  keyFormFieldSurfaceTransitionClassName,
  "absolute left-1/2 top-2 block w-max -translate-x-1/2 rounded-[10px]",
);

const keyFieldOverlayActionRowClassName =
  "flex h-5 shrink-0 items-center gap-1 px-2 text-[12px] leading-none [&_svg]:!size-3 [&_svg]:shrink-0";

const keyFieldOverlayTriggerClassName =
  "pointer-events-none absolute inset-0 z-10 invisible group-hover/key-field:visible group-hover/key-field:pointer-events-auto focus-visible:outline-none";

const keyFieldSingleLineControlClassName =
  "m-0 block w-full min-w-0 border-0 bg-transparent p-0 text-base leading-5 text-foreground outline-none md:text-sm";

/** Matches Tailwind `h-5` / `leading-5` for a single-line control. */
const KEY_FIELD_SINGLE_LINE_HEIGHT_PX = 20;

export type KeyFieldProps = Omit<
  React.ComponentPropsWithoutRef<"div">,
  "children"
> & {
  label: string;
  value?: React.ReactNode;
  children?: React.ReactNode;
  /** Optional leading control (e.g. search icon) before the value input. */
  leading?: React.ReactNode;
  mode?: KeyFormMode;
  editableLabel?: boolean;
  editableValue?: boolean;
  multilineValue?: boolean;
  /** Cap auto-growing multiline height (line count at `leading-5`); overflow scrolls. */
  multilineMaxRows?: number;
  dateValue?: boolean;
  addressValue?: boolean;
  recoveryCodesValue?: boolean;
  cardValue?: boolean;
  cardExpiryValue?: boolean;
  pinValue?: boolean;
  recoveryCodesRevealed?: boolean;
  fileValue?: boolean;
  fileUploadConstraints?: KeyFieldFileUploadConstraints;
  onFileUpload?: KeyFieldFileUploadHandler;
  onFileOpen?: (file: KeyFieldFileValue) => Promise<string>;
  /**
   * When set, view-mode file click/open uses this instead of download + lightbox.
   * Extension uses it to deep-link into web; leave unset on web so onFileOpen runs.
   */
  onFileActivate?: (file: KeyFieldFileValue) => void;
  autoFocusValue?: boolean;
  /** Bumps when the parent requests value focus again for the same field. */
  autoFocusValueRequest?: number;
  reorderable?: boolean;
  onLabelChange?: (label: string) => void;
  onValueChange?: (value: string) => void;
  onValueBlur?: () => void;
  onValueFocus?: () => void;
  /** Marks the value control as part of the password generator trigger area (outside-click handling). */
  passwordGeneratorTrigger?: boolean;
  /** Multiline secret: concealed as a single line; revealed as a compact textarea. */
  secretMultilineValue?: boolean;
  transformValueInput?: (
    value: string,
    context: KeyFieldValueTransformContext,
  ) => string;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  copyValue?: string;
  copyLabel?: string;
  copySuccessLabel?: string | null;
  copyIcon?: React.ReactNode;
  copySuccessIcon?: React.ReactNode;
  copyIconPosition?: "start" | "end";
  copyHoverClassName?: string;
  copyHoverActiveClassName?: string;
  copyTextClassName?: string;
  statusOverlayLabel?: string;
  floatingActions?: React.ReactNode;
  isHoverLocked?: boolean;
  /** Hides the actions column on field hover so floating controls stay clickable. */
  actionsHideOnFieldHover?: boolean;
  forceActive?: boolean;
  isInvalid?: boolean;
  fieldOverlay?: React.ReactNode;
  concealValue?: boolean;
  concealedValue?: string;
  onCopyAction?: (value: string) => void | Promise<void>;
  labelClassName?: string;
  valueClassName?: string;
  controlButtonClassName?: string;
  dragHandleProps?: React.HTMLAttributes<HTMLSpanElement>;
  addressFieldPlaceholders?: {
    apartment: string;
    house: string;
    street: string;
    city: string;
    state: string;
    postalCode: string;
    country: string;
  };
  addressSearchCountriesPlaceholder?: string;
  addressNoCountriesFoundMessage?: string;
  /** BCP 47 locale for address country labels (Intl.DisplayNames region). */
  countryLocale?: string;
  recoveryCodesPlaceholder?: string;
  fileUploadLabel?: string;
  fileClearLabel?: string;
  fileOpenLabel?: string;
  fileDownloadLabel?: string;
  fileCloseLabel?: string;
  fileUploadHintLabels?: KeyFieldFileUploadHintLabels;
  /** When false, the file field cannot be cleared in edit mode (delete field instead). */
  fileClearEnabled?: boolean;
  /** Keep the drop zone and upload every file from one selection. */
  fileUploadMultiple?: boolean;
  /** `accept` for the file picker. Omitted leaves it unfiltered. */
  fileAccept?: string;
  /** Id forwarded to the hidden file input. */
  fileInputId?: string;
  /** Disables the drop zone. A selected file can still be cleared when `fileClearEnabled` is true. */
  fileUploadDisabled?: boolean;
  valuePlaceholder?: string;
  surfaceRounding?: KeyFieldSurfaceRounding;
  datePickerLocale?: Locale;
};

export const KeyField = React.forwardRef<HTMLDivElement, KeyFieldProps>(
  (
    {
      className,
      label,
      value,
      children,
      leading,
      mode = "view",
      editableLabel = false,
      editableValue = false,
      multilineValue = false,
      multilineMaxRows,
      dateValue = false,
      addressValue = false,
      recoveryCodesValue = false,
      cardValue = false,
      cardExpiryValue = false,
      pinValue = false,
      recoveryCodesRevealed = false,
      fileValue = false,
      fileUploadConstraints = defaultKeyFieldFileUploadConstraints,
      onFileUpload,
      onFileOpen,
      onFileActivate,
      autoFocusValue = false,
      autoFocusValueRequest = 0,
      reorderable = false,
      onLabelChange,
      onValueChange,
      onValueBlur,
      onValueFocus,
      passwordGeneratorTrigger = false,
      secretMultilineValue = false,
      transformValueInput,
      meta,
      actions,
      copyValue,
      copyLabel = "Copy",
      copySuccessLabel = "Coped",
      copyIcon,
      copySuccessIcon,
      copyIconPosition = "start",
      copyHoverClassName,
      copyHoverActiveClassName,
      copyTextClassName,
      statusOverlayLabel,
      floatingActions,
      isHoverLocked = false,
      actionsHideOnFieldHover = false,
      forceActive = false,
      isInvalid = false,
      fieldOverlay,
      concealValue = false,
      concealedValue = "••••••••••",
      onCopyAction,
      labelClassName,
      valueClassName,
      controlButtonClassName,
      dragHandleProps,
      addressFieldPlaceholders,
      addressSearchCountriesPlaceholder,
      addressNoCountriesFoundMessage,
      countryLocale = "en",
      recoveryCodesPlaceholder,
      fileUploadLabel,
      fileClearLabel = "Delete file",
      fileOpenLabel = "Open",
      fileDownloadLabel = "Download",
      fileCloseLabel = "Close",
      fileUploadHintLabels,
      fileClearEnabled = true,
      fileUploadMultiple = false,
      fileAccept,
      fileInputId,
      fileUploadDisabled = false,
      valuePlaceholder,
      surfaceRounding,
      datePickerLocale,
      draggable,
      onDragStart,
      onDragEnd,
      onClick,
      ...props
    },
    ref,
  ) => {
    const [isEditingLabel, setIsEditingLabel] = React.useState(false);
    const [isValueFocused, setIsValueFocused] = React.useState(false);
    const [isDatePickerOpen, setIsDatePickerOpen] = React.useState(false);
    const hasAutoFocusedValueRef = React.useRef(false);
    const lastAutoFocusRequestRef = React.useRef<number | undefined>(undefined);
    const prevSecretMultilineValueRef = React.useRef(secretMultilineValue);
    const ignoreValueBlurRef = React.useRef(false);
    const valueInputRef = React.useRef<HTMLInputElement | null>(null);
    const labelInputRef = React.useRef<HTMLInputElement | null>(null);
    const valueTextareaRef = React.useRef<HTMLTextAreaElement | null>(null);
    const valueContainerRef = React.useRef<HTMLDivElement | null>(null);
    const [draftLabel, setDraftLabel] = React.useState(label);
    const stringValue = typeof value === "string" ? value : undefined;
    const [draftValue, setDraftValue] = React.useState(stringValue ?? "");
    const canEditLabel = mode === "edit" && editableLabel;
    const canEditValue =
      mode === "edit" &&
      editableValue &&
      children === undefined &&
      stringValue !== undefined;
    const canReorder = mode === "edit" && reorderable;
    if (prevSecretMultilineValueRef.current !== secretMultilineValue) {
      prevSecretMultilineValueRef.current = secretMultilineValue;
      ignoreValueBlurRef.current = true;
    }
    const shouldConcealValue =
      concealValue && !isValueFocused && draftValue.length > 0;
    const useCompactMultilineEditor =
      secretMultilineValue && !shouldConcealValue;
    const useConcealedSingleLineEditor =
      secretMultilineValue && shouldConcealValue;
    const shouldAutoResizeTextarea =
      multilineValue || recoveryCodesValue || secretMultilineValue;
    const displayedValue = shouldConcealValue
      ? concealedValue
      : (children ?? value);
    const formattedAddressValue =
      addressValue && typeof stringValue === "string"
        ? formatKeyFieldAddressCopyValue(parseKeyFieldAddressValue(stringValue), countryLocale)
        : "";
    const parsedRecoveryCodesValue =
      recoveryCodesValue && typeof stringValue === "string"
        ? parseKeyFieldRecoveryCodesValue(stringValue)
        : [];
    const parsedFileValue = fileValue
      ? parseKeyFieldFileValue(draftValue)
      : null;
    const [fileValidationError, setFileValidationError] = React.useState(false);
    const [fileLightboxFile, setFileLightboxFile] = React.useState<
      (KeyFieldFileValue & { url: string }) | null
    >(null);
    const hasValidationError = isInvalid || (fileValue && fileValidationError);
    const isSurfaceActiveByState =
      (dateValue && isDatePickerOpen) || forceActive;
    const hasOpenOverlay =
      Boolean(fieldOverlay) || forceActive || (dateValue && isDatePickerOpen);
    const showPortaledOverlay =
      Boolean(fieldOverlay) || (dateValue && canEditValue && isDatePickerOpen);
    const canShowStatusOverlay =
      mode === "view" &&
      Boolean(statusOverlayLabel) &&
      !(recoveryCodesValue && recoveryCodesRevealed);
    const canOpenFileValue =
      mode === "view" && fileValue && parsedFileValue !== null;
    // Explicit copyValue (including "") wins — never fall back to stringValue when
    // the caller disabled click-to-copy for rich/multiline fields.
    const copyText = copyValue !== undefined ? copyValue : stringValue;
    const canCopyValue =
      mode === "view" &&
      typeof copyText === "string" &&
      copyText.length > 0 &&
      !fileValue &&
      !(recoveryCodesValue && recoveryCodesRevealed);
    const hasValueOverlay =
      canCopyValue || canOpenFileValue || canShowStatusOverlay;
    const actionsWrapperClassName = cn(
      "relative z-10 flex shrink-0 items-center gap-1",
      actionsHideOnFieldHover &&
        "transition-opacity group-hover/key-field:invisible group-hover/key-field:pointer-events-none group-hover/key-field:opacity-0",
      actionsHideOnFieldHover &&
        isHoverLocked &&
        "invisible pointer-events-none opacity-0",
    );
    const [isCopied, setIsCopied] = React.useState(false);
    const copyResetTimeoutRef = React.useRef<ReturnType<
      typeof setTimeout
    > | null>(null);
    const showCopySuccess = isCopied && copySuccessLabel != null;
    const currentCopyIcon = showCopySuccess
      ? (copySuccessIcon ?? <KeyFieldCopySuccessIcon className="size-4" />)
      : (copyIcon ?? <KeyFieldCopyIcon className="size-4" />);

    const multilineScrollMaxHeightPx =
      multilineValue && multilineMaxRows != null && multilineMaxRows > 0
        ? multilineMaxRows * KEY_FIELD_SINGLE_LINE_HEIGHT_PX
        : null;

    const resizeTextarea = React.useCallback(() => {
      if (!shouldAutoResizeTextarea) {
        return;
      }

      const valueControl = valueTextareaRef.current;
      if (!valueControl) {
        return;
      }

      valueControl.style.height = "auto";
      const measuredHeight = valueControl.scrollHeight;
      const nextHeight = secretMultilineValue
        ? Math.max(KEY_FIELD_SINGLE_LINE_HEIGHT_PX, measuredHeight)
        : measuredHeight;
      // When `multilineMaxRows` is set, ScrollArea caps height; textarea grows with content.
      valueControl.style.height = `${nextHeight}px`;
      valueControl.style.overflowY = "hidden";
    }, [secretMultilineValue, shouldAutoResizeTextarea]);

    const setValueTextareaRef = React.useCallback(
      (node: HTMLTextAreaElement | null) => {
        valueTextareaRef.current = node;
        if (node && shouldAutoResizeTextarea) {
          resizeTextarea();
          window.requestAnimationFrame(resizeTextarea);
        }
      },
      [resizeTextarea, shouldAutoResizeTextarea],
    );

    const revealSecretMultilineEditor = React.useCallback(() => {
      setIsValueFocused(true);
      onValueFocus?.();
    }, [onValueFocus]);

    const handleValueControlBlur = React.useCallback(() => {
      if (ignoreValueBlurRef.current) {
        return;
      }
      setIsValueFocused(false);
      onValueBlur?.();
    }, [onValueBlur]);

    const focusValueControl = React.useCallback(() => {
      if (fileValue) {
        return;
      }

      if (
        secretMultilineValue &&
        concealValue &&
        draftValue.length > 0 &&
        !isValueFocused
      ) {
        revealSecretMultilineEditor();
        return;
      }

      if (multilineValue || recoveryCodesValue || secretMultilineValue) {
        valueTextareaRef.current?.focus();
        return;
      }

      if (dateValue) {
        valueInputRef.current?.focus();
        return;
      }

      if (addressValue) {
        valueInputRef.current?.focus();
        return;
      }

      valueInputRef.current?.focus();
    }, [
      addressValue,
      concealValue,
      dateValue,
      draftValue.length,
      fileValue,
      isValueFocused,
      multilineValue,
      recoveryCodesValue,
      revealSecretMultilineEditor,
      secretMultilineValue,
    ]);

    const getValueControlElement = React.useCallback((): HTMLElement | null => {
      if (fileValue) {
        return null;
      }

      if (multilineValue || recoveryCodesValue || secretMultilineValue) {
        return valueTextareaRef.current;
      }

      return valueInputRef.current;
    }, [fileValue, multilineValue, recoveryCodesValue, secretMultilineValue]);

    React.useEffect(() => {
      setDraftLabel(label);
    }, [label]);

    React.useEffect(() => {
      setDraftValue(stringValue ?? "");
    }, [stringValue]);

    React.useLayoutEffect(() => {
      if (shouldAutoResizeTextarea) {
        resizeTextarea();
      }
    }, [draftValue, shouldAutoResizeTextarea, resizeTextarea]);

    React.useLayoutEffect(() => {
      if (
        !canEditValue ||
        !secretMultilineValue ||
        !isValueFocused ||
        shouldConcealValue
      ) {
        return;
      }

      const textarea = valueTextareaRef.current;
      if (!textarea) {
        return;
      }

      resizeTextarea();

      if (document.activeElement !== textarea) {
        textarea.focus();
        const end = textarea.value.length;
        textarea.setSelectionRange(end, end);
      }
    }, [
      canEditValue,
      isValueFocused,
      resizeTextarea,
      secretMultilineValue,
      shouldConcealValue,
    ]);

    React.useEffect(() => {
      if (!ignoreValueBlurRef.current) {
        return;
      }

      ignoreValueBlurRef.current = false;

      if (!canEditValue) {
        return;
      }

      setIsValueFocused(true);

      function focusAfterSecretEditorSwap() {
        if (secretMultilineValue) {
          const textarea = valueTextareaRef.current;
          if (!textarea) {
            return;
          }
          if (document.activeElement !== textarea) {
            textarea.focus();
            const end = textarea.value.length;
            textarea.setSelectionRange(end, end);
          }
          return;
        }

        valueInputRef.current?.focus();
      }

      focusAfterSecretEditorSwap();
      window.requestAnimationFrame(focusAfterSecretEditorSwap);
    }, [canEditValue, secretMultilineValue]);

    React.useEffect(() => {
      if (!autoFocusValue) {
        hasAutoFocusedValueRef.current = false;
        lastAutoFocusRequestRef.current = undefined;
        return undefined;
      }

      if (
        hasAutoFocusedValueRef.current &&
        lastAutoFocusRequestRef.current === autoFocusValueRequest
      ) {
        return undefined;
      }

      hasAutoFocusedValueRef.current = true;
      lastAutoFocusRequestRef.current = autoFocusValueRequest;

      let cancelled = false;
      let retryTimeoutId: number | undefined;

      function markValueFocusedIfNeeded() {
        if (!canEditValue || fileValue) {
          return;
        }

        setIsValueFocused(true);
      }

      function tryAutoFocus(attempt = 0) {
        if (cancelled) {
          return;
        }

        if (dateValue) {
          setIsDatePickerOpen(true);
        }

        focusValueControl();

        const control = getValueControlElement();
        if (control && document.activeElement === control) {
          if (dateValue) {
            setIsValueFocused(true);
            setIsDatePickerOpen(true);
          } else {
            markValueFocusedIfNeeded();
          }
          return;
        }

        if (attempt < 12) {
          retryTimeoutId = window.setTimeout(
            () => tryAutoFocus(attempt + 1),
            50,
          );
        }
      }

      const frameId = window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => tryAutoFocus());
      });

      return () => {
        cancelled = true;
        window.cancelAnimationFrame(frameId);
        if (retryTimeoutId) {
          window.clearTimeout(retryTimeoutId);
        }
      };
    }, [
      autoFocusValue,
      autoFocusValueRequest,
      canEditValue,
      dateValue,
      fileValue,
      focusValueControl,
      getValueControlElement,
    ]);

    React.useEffect(() => {
      if (canEditValue) {
        return;
      }

      setIsValueFocused(false);
      setIsDatePickerOpen(false);
    }, [canEditValue]);

    React.useEffect(
      () => () => {
        if (copyResetTimeoutRef.current) {
          clearTimeout(copyResetTimeoutRef.current);
        }
      },
      [],
    );

    React.useEffect(
      () => () => {
        if (fileLightboxFile?.url.startsWith("blob:")) {
          URL.revokeObjectURL(fileLightboxFile.url);
        }
      },
      [fileLightboxFile],
    );

    const closeDatePicker = React.useCallback(() => {
      setIsDatePickerOpen(false);
      setIsValueFocused(false);
      valueInputRef.current?.blur();
    }, []);

    const handleDatePickerValueChange = React.useCallback(
      (nextValue: string) => {
        setDraftValue(nextValue);
        onValueChange?.(nextValue);
      },
      [onValueChange],
    );

    const handleDateInputFocus = React.useCallback(() => {
      setIsValueFocused(true);
      setIsDatePickerOpen(true);
    }, []);

    const handleDateInputBlur = React.useCallback(() => {
      window.setTimeout(() => {
        const activeElement = document.activeElement;
        if (isKeyFieldDatePickerInteractionTarget(activeElement)) {
          return;
        }
        closeDatePicker();
      }, 0);
    }, [closeDatePicker]);

    React.useEffect(() => {
      if (!dateValue || !isDatePickerOpen) {
        return undefined;
      }

      function handleDocumentPointerDown(event: PointerEvent) {
        const target = event.target instanceof Element ? event.target : null;
        if (isKeyFieldDatePickerInteractionTarget(target)) {
          return;
        }
        if (
          valueInputRef.current &&
          target &&
          valueInputRef.current.contains(target)
        ) {
          return;
        }
        closeDatePicker();
      }

      const timeoutId = window.setTimeout(() => {
        document.addEventListener("pointerdown", handleDocumentPointerDown);
      }, 0);

      return () => {
        window.clearTimeout(timeoutId);
        document.removeEventListener("pointerdown", handleDocumentPointerDown);
      };
    }, [closeDatePicker, dateValue, isDatePickerOpen]);

    function commitLabel() {
      const nextLabel = draftLabel.trim();
      setIsEditingLabel(false);
      if (nextLabel && nextLabel !== label) {
        onLabelChange?.(nextLabel);
      } else {
        setDraftLabel(label);
      }
    }

    function startEditingLabel() {
      if (addressValue || recoveryCodesValue || fileValue) {
        setIsValueFocused(false);
      }
      setIsEditingLabel(true);
    }

    function handleLabelFocus(event: React.FocusEvent<HTMLInputElement>) {
      event.stopPropagation();
      startEditingLabel();
    }

    function focusLabelInputWithSelection() {
      startEditingLabel();
      requestAnimationFrame(() => {
        const input = labelInputRef.current;
        if (!input) {
          return;
        }
        input.focus();
        input.select();
      });
    }

    function handleValueChange(
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) {
      const nativeEvent =
        event.nativeEvent instanceof InputEvent ? event.nativeEvent : undefined;
      const nextValue = transformValueInput
        ? transformValueInput(event.target.value, {
            previousValue: draftValue,
            selectionStart: event.currentTarget.selectionStart,
            inputType: nativeEvent?.inputType,
          })
        : event.target.value;
      setDraftValue(nextValue);
      onValueChange?.(nextValue);
    }

    async function handleCopyClick(event: React.MouseEvent<HTMLButtonElement>) {
      event.preventDefault();
      event.stopPropagation();
      if (!canCopyValue) {
        return;
      }

      if (onCopyAction) {
        await onCopyAction(copyText);
      } else {
        await navigator.clipboard.writeText(copyText);
      }
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("okkey:sensitive-clipboard", { detail: { text: copyText } }),
        );
      }
      if (copySuccessLabel != null) {
        setIsCopied(true);
      }
      if (copyResetTimeoutRef.current) {
        clearTimeout(copyResetTimeoutRef.current);
      }
      copyResetTimeoutRef.current = setTimeout(() => {
        setIsCopied(false);
        copyResetTimeoutRef.current = null;
      }, 3000);
    }

    function handleOpenFileClick(event: React.MouseEvent<HTMLButtonElement>) {
      event.preventDefault();
      event.stopPropagation();
      handleOpenFile();
    }

    async function resolveFileUrl(
      file: KeyFieldFileValue,
    ): Promise<string | null> {
      if (file.url) {
        return file.url;
      }
      if (!onFileOpen) {
        return null;
      }
      return onFileOpen(file);
    }

    function closeFileLightbox() {
      if (fileLightboxFile?.url.startsWith("blob:")) {
        URL.revokeObjectURL(fileLightboxFile.url);
      }
      setFileLightboxFile(null);
    }

    function handleOpenFile() {
      if (!parsedFileValue) {
        return;
      }

      if (onFileActivate) {
        onFileActivate(parsedFileValue);
        return;
      }

      void (async () => {
        const url = await resolveFileUrl(parsedFileValue);
        if (!url) {
          return;
        }

        if (isKeyFieldFileImageMimeType(
          resolveKeyFieldFileMimeType(parsedFileValue.name, parsedFileValue.mimeType),
        )) {
          setFileLightboxFile({ ...parsedFileValue, url });
          return;
        }

        window.open(url, "_blank", "noopener,noreferrer");
      })();
    }

    function handleFileClear() {
      if (!parsedFileValue) {
        return;
      }

      setDraftValue("");
      onValueChange?.("");
    }

    function handleFieldClick(event: React.MouseEvent<HTMLDivElement>) {
      onClick?.(event);
      if (event.defaultPrevented) {
        return;
      }

      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest(
          "button,input,textarea,select,a,[role='button'],[role='checkbox'],label,[data-key-field-drag-handle]",
        )
      ) {
        return;
      }

      if (canEditValue) {
        focusValueControl();
      }
    }

    const multilineTextarea =
      canEditValue && multilineValue ? (
        <textarea
          ref={setValueTextareaRef}
          value={draftValue}
          rows={2}
          placeholder={valuePlaceholder}
          onChange={handleValueChange}
          onFocus={() => {
            setIsValueFocused(true);
            resizeTextarea();
          }}
          onBlur={() => setIsValueFocused(false)}
          className={cn(
            "min-h-10 w-full min-w-0 resize-none overflow-hidden bg-transparent p-0 text-base leading-5 text-foreground outline-none placeholder:text-muted-foreground md:text-sm",
            multilineScrollMaxHeightPx != null && "pr-4",
          )}
        />
      ) : null;

    const multilineValueEditor =
      multilineTextarea == null
        ? null
        : multilineScrollMaxHeightPx != null ? (
            <ScrollArea
              className="-mr-4"
              style={{ maxHeight: multilineScrollMaxHeightPx }}
            >
              {multilineTextarea}
            </ScrollArea>
          ) : (
            multilineTextarea
          );

    return (
      <div
        ref={ref}
        className={cn(
          "group/key-field -mt-px flex min-w-0 items-center gap-2.5 border-x border-y border-x-transparent border-y-border px-4 py-2",
          keyFormFieldSurfaceTransitionClassName,
          surfaceRounding && keyFieldSurfaceRoundingClassName(surfaceRounding),
          fieldOverlay && "relative",
          hasValueOverlay && "relative",
          hasValueOverlay && [
            "overflow-visible",
            "group-hover/key-field:z-20",
            isHoverLocked && "z-20",
            copyHoverClassName,
          ],
          isHoverLocked && copyHoverActiveClassName,
          className,
          hasOpenOverlay && "relative z-20",
          Boolean(floatingActions) && "relative",
          // Skip field focus ring when focus is inside nested chrome (markdown preview /
          // code-block copy / ScrollArea viewport), including :focus-within descendants.
          !hasValidationError && [
            "focus-within:relative focus-within:z-10",
            "focus-within:border-x-[color:var(--accent-active)] focus-within:!border-y-[color:var(--accent-active)]",
            "focus-within:shadow-[0_0_0_2px_hsl(var(--accent)_/_var(--accent-ring-alpha))]",
            "has-[[data-key-field-no-focus-ring]:focus]:!border-x-transparent",
            "has-[[data-key-field-no-focus-ring]:focus]:!border-y-border",
            "has-[[data-key-field-no-focus-ring]:focus]:!shadow-none",
            "has-[[data-key-field-no-focus-ring]:focus-visible]:!border-x-transparent",
            "has-[[data-key-field-no-focus-ring]:focus-visible]:!border-y-border",
            "has-[[data-key-field-no-focus-ring]:focus-visible]:!shadow-none",
            "has-[[data-key-field-no-focus-ring]:focus-within]:!border-x-transparent",
            "has-[[data-key-field-no-focus-ring]:focus-within]:!border-y-border",
            "has-[[data-key-field-no-focus-ring]:focus-within]:!shadow-none",
          ],
          hasValidationError && [
            "relative z-[1]",
            keyFormFieldSurfaceErrorRingClassName,
            "focus-within:z-10",
          ],
          isSurfaceActiveByState &&
            !hasValidationError && [
              "relative z-10",
              keyFormFieldSurfaceFocusRingClassName,
            ],
          isSurfaceActiveByState && hasValidationError && "relative z-10",
        )}
        draggable={canReorder ? draggable : false}
        onDragStart={canReorder ? onDragStart : undefined}
        onDragEnd={canReorder ? onDragEnd : undefined}
        onClick={handleFieldClick}
        {...props}
      >
        {canReorder ? (
          <span
            className={cn(
              "-ml-2 flex size-4 shrink-0 touch-none items-center justify-center text-muted-foreground/70",
              "cursor-grab active:cursor-grabbing",
              dragHandleProps?.className,
            )}
            aria-hidden
            data-key-field-drag-handle
            {...dragHandleProps}
          >
            <GripIcon className="size-4" />
          </span>
        ) : null}

        {canCopyValue ? (
          <button
            type="button"
            className={cn(
              keyFieldOverlayTriggerClassName,
              isHoverLocked && "visible pointer-events-auto",
            )}
            onClick={handleCopyClick}
          >
            <span
              className={cn(
                keyFieldOverlayActionClassName,
                copyTextClassName ?? keyFieldOverlayActionBgClassName,
              )}
            >
              <span className={keyFieldOverlayActionRowClassName}>
                {copyIconPosition === "start" ? currentCopyIcon : null}
                {showCopySuccess ? copySuccessLabel : copyLabel}
                {copyIconPosition === "end" ? currentCopyIcon : null}
              </span>
            </span>
          </button>
        ) : null}

        {canOpenFileValue ? (
          <button
            type="button"
            className={cn(
              keyFieldOverlayTriggerClassName,
              isHoverLocked && "visible pointer-events-auto",
            )}
            onClick={handleOpenFileClick}
          >
            <span
              className={cn(
                keyFieldOverlayActionClassName,
                copyTextClassName ?? keyFieldOverlayActionBgClassName,
              )}
            >
              <span className={keyFieldOverlayActionRowClassName}>
                <OpenFileIcon />
                {fileOpenLabel}
              </span>
            </span>
          </button>
        ) : null}

        {canShowStatusOverlay ? (
          <div
            className={cn(
              keyFieldOverlayTriggerClassName,
              isHoverLocked && "visible",
            )}
          >
            <span
              className={cn(
                keyFieldOverlayActionClassName,
                copyTextClassName ?? keyFieldOverlayActionBgClassName,
              )}
            >
              <span className={keyFieldOverlayActionRowClassName}>
                {statusOverlayLabel}
              </span>
            </span>
          </div>
        ) : null}

        {floatingActions ? (
          <div
            className={cn(
              "pointer-events-none absolute inset-y-0 right-4 z-20 flex items-center gap-1 opacity-0 transition-opacity",
              "group-hover/key-field:pointer-events-auto group-hover/key-field:opacity-100",
              isHoverLocked && "pointer-events-auto opacity-100",
            )}
          >
            {floatingActions}
          </div>
        ) : null}

        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-1.5">
            {canEditLabel ? (
              <input
                ref={labelInputRef}
                data-key-field-label-input
                value={draftLabel}
                readOnly={!isEditingLabel}
                onChange={(event) => setDraftLabel(event.target.value)}
                onFocus={handleLabelFocus}
                onBlur={commitLabel}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitLabel();
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setDraftLabel(label);
                    setIsEditingLabel(false);
                    labelInputRef.current?.blur();
                  }
                }}
                className={cn(
                  "h-5 w-auto max-w-full min-w-0 cursor-text bg-transparent p-0 text-xs text-foreground outline-none [field-sizing:content]",
                  "focus-visible:ring-0",
                  labelClassName,
                )}
              />
            ) : (
              <span
                className={cn(
                  "min-w-0 truncate text-xs leading-5 text-muted-foreground",
                  labelClassName,
                )}
              >
                {label}
              </span>
            )}
            {canEditLabel && !isEditingLabel ? (
              <Button
                type="button"
                variant="ghost"
                size="iconSm"
                className={cn(
                  "size-5 min-h-5 min-w-5 rounded-sm text-muted-foreground hover:text-foreground",
                  controlButtonClassName,
                )}
                onClick={(event) => {
                  event.stopPropagation();
                  focusLabelInputWithSelection();
                }}
                aria-label="Редактировать лейбл поля"
              >
                <PencilIcon className="size-3.5" />
              </Button>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {leading ? (
              <div className="flex shrink-0 items-center self-center text-muted-foreground">
                {leading}
              </div>
            ) : null}
            <div
              ref={valueContainerRef}
              className={cn(
                "relative min-w-0 flex-1 text-sm leading-5 text-foreground",
                fileValue ? "min-h-20" : "min-h-5",
                mode === "view" &&
                  !canEditValue &&
                  !addressValue &&
                  !recoveryCodesValue &&
                  !fileValue &&
                  "break-all",
                mode === "view" && canCopyValue && "select-none",
                valueClassName,
              )}
            >
              {canEditValue ? (
                useConcealedSingleLineEditor ? (
                  <input
                    ref={valueInputRef}
                    value={concealedValue}
                    readOnly
                    onFocus={revealSecretMultilineEditor}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      revealSecretMultilineEditor();
                    }}
                    className={cn(
                      keyFieldSingleLineControlClassName,
                      "h-5 cursor-text",
                    )}
                  />
                ) : useCompactMultilineEditor ? (
                  <textarea
                    ref={setValueTextareaRef}
                    value={draftValue}
                    placeholder={valuePlaceholder}
                    autoComplete="off"
                    onChange={handleValueChange}
                    onFocus={() => {
                      setIsValueFocused(true);
                      resizeTextarea();
                      onValueFocus?.();
                    }}
                    onBlur={handleValueControlBlur}
                    style={{ height: KEY_FIELD_SINGLE_LINE_HEIGHT_PX }}
                    className={cn(
                      keyFieldSingleLineControlClassName,
                      "resize-none overflow-hidden placeholder:text-muted-foreground",
                    )}
                  />
                ) : multilineValue ? (
                  multilineValueEditor
                ) : recoveryCodesValue ? (
                  <KeyFieldRecoveryCodesInput
                    textareaRef={setValueTextareaRef}
                    value={draftValue}
                    onValueChange={(nextValue) => {
                      setDraftValue(nextValue);
                      onValueChange?.(nextValue);
                    }}
                    onFocus={() => {
                      setIsValueFocused(true);
                      resizeTextarea();
                    }}
                    onBlur={() => setIsValueFocused(false)}
                    placeholder={recoveryCodesPlaceholder ?? valuePlaceholder}
                  />
                ) : fileValue ? (
                  <KeyFieldFileInput
                    value={draftValue}
                    onValueChange={(nextValue) => {
                      setDraftValue(nextValue);
                      onValueChange?.(nextValue);
                    }}
                    onUploadFile={onFileUpload}
                    onResolveFileUrl={onFileOpen}
                    uploadConstraints={fileUploadConstraints}
                    onValidationErrorChange={setFileValidationError}
                    uploadLabel={fileUploadLabel}
                    uploadHintLabels={fileUploadHintLabels}
                    downloadLabel={fileDownloadLabel}
                    closeLabel={fileCloseLabel}
                    uploadMultiple={fileUploadMultiple}
                    accept={fileAccept}
                    inputId={fileInputId}
                    disabled={fileUploadDisabled}
                    onClear={fileClearEnabled ? handleFileClear : undefined}
                    deleteLabel={fileClearLabel}
                  />
                ) : addressValue ? (
                  <KeyFieldAddressInput
                    streetInputRef={valueInputRef}
                    value={draftValue}
                    onValueChange={(nextValue) => {
                      setDraftValue(nextValue);
                      onValueChange?.(nextValue);
                    }}
                    onFocus={() => setIsValueFocused(true)}
                    onBlur={() => setIsValueFocused(false)}
                    fieldPlaceholders={addressFieldPlaceholders}
                    searchCountriesPlaceholder={
                      addressSearchCountriesPlaceholder
                    }
                    noCountriesFoundMessage={addressNoCountriesFoundMessage}
                    countryLocale={countryLocale}
                  />
                ) : dateValue ? (
                  <KeyFieldDateInput
                    inputRef={valueInputRef}
                    value={draftValue}
                    onValueChange={(nextValue) => {
                      setDraftValue(nextValue);
                      onValueChange?.(nextValue);
                    }}
                    onFocus={handleDateInputFocus}
                    onBlur={handleDateInputBlur}
                    placeholder={valuePlaceholder}
                    aria-label={label}
                    autoComplete={/bday|birth|рожд|dob/i.test(label) ? "bday" : undefined}
                  />
                ) : (
                  <input
                    ref={valueInputRef}
                    value={shouldConcealValue ? concealedValue : draftValue}
                    placeholder={
                      shouldConcealValue && draftValue.length > 0
                        ? undefined
                        : valuePlaceholder
                    }
                    // Vault item fields must not receive browser password-manager
                    // autofill (it races Playwright fills into the item title).
                    autoComplete="off"
                    onChange={handleValueChange}
                    onFocus={() => {
                      setIsValueFocused(true);
                      onValueFocus?.();
                    }}
                    onBlur={handleValueControlBlur}
                    inputMode={
                      cardValue || cardExpiryValue || pinValue
                        ? "numeric"
                        : undefined
                    }
                    maxLength={pinValue ? 3 : undefined}
                    {...(passwordGeneratorTrigger
                      ? { "data-password-generator-trigger": true }
                      : {})}
                    className="h-5 w-full min-w-0 bg-transparent p-0 text-base leading-5 text-foreground outline-none placeholder:text-muted-foreground md:text-sm"
                  />
                )
              ) : recoveryCodesValue ? (
                recoveryCodesRevealed ? (
                  <KeyFieldRecoveryCodesChecklistView
                    codes={parsedRecoveryCodesValue}
                    readOnly
                  />
                ) : (
                  <KeyFieldRecoveryCodesConcealedView
                    codes={parsedRecoveryCodesValue}
                  />
                )
              ) : fileValue ? (
                <KeyFieldFileView
                  value={draftValue}
                  onOpen={mode === "view" ? handleOpenFile : undefined}
                  onResolveFileUrl={onFileOpen}
                  downloadLabel={fileDownloadLabel}
                  closeLabel={fileCloseLabel}
                />
              ) : addressValue ? (
                formattedAddressValue
              ) : secretMultilineValue && !shouldConcealValue ? (
                <span className="whitespace-pre-wrap break-words">
                  {displayedValue}
                </span>
              ) : (
                displayedValue
              )}
            </div>
            <KeyFieldPortaledOverlay
              open={showPortaledOverlay}
              anchorRef={valueContainerRef}
            >
              {dateValue && canEditValue && isDatePickerOpen ? (
                <KeyFieldDatePickerPanel
                  value={draftValue}
                  onValueChange={handleDatePickerValueChange}
                  onClose={closeDatePicker}
                  locale={datePickerLocale}
                />
              ) : null}
              {fieldOverlay}
            </KeyFieldPortaledOverlay>
            {meta ? <div className="shrink-0">{meta}</div> : null}
          </div>
        </div>

        {actions ? (
          <div className={actionsWrapperClassName}>{actions}</div>
        ) : null}
        {fileLightboxFile ? (
          <KeyFieldFileLightbox
            file={fileLightboxFile}
            onClose={closeFileLightbox}
            downloadLabel={fileDownloadLabel}
            closeLabel={fileCloseLabel}
          />
        ) : null}
      </div>
    );
  },
);
KeyField.displayName = "KeyField";
