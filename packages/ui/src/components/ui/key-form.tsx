import * as React from "react";

import { cn } from "../../lib/utils.js";
import { Button } from "./button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu.js";
import {
  keyFieldTypeOptions,
  type KeyFieldTypeOption,
  type KeyFormMode,
} from "./key-field.js";
import { PlusIcon } from "./plus-icon.js";

export type KeyFormProps = React.ComponentPropsWithoutRef<"div"> & {
  mode?: KeyFormMode;
  addSectionLabel?: string;
  fieldTypes?: readonly KeyFieldTypeOption[];
  onAddSection?: (type: KeyFieldTypeOption) => void;
  /** Optional actions rendered above the "+ Add section" control (e.g. Sign in with). */
  leadingActions?: React.ReactNode;
};

export const KeyForm = React.forwardRef<HTMLDivElement, KeyFormProps>(
  (
    {
      className,
      mode = "view",
      addSectionLabel = "Добавить секцию с полем",
      fieldTypes = keyFieldTypeOptions,
      onAddSection,
      leadingActions,
      children,
      ...props
    },
    ref,
  ) => {
    const canAddSection = mode === "edit" && Boolean(onAddSection);
    const pendingAddSectionTypeRef = React.useRef<KeyFieldTypeOption | null>(null);

    function queueAddSection(type: KeyFieldTypeOption) {
      pendingAddSectionTypeRef.current = type;
    }

    function flushQueuedAddSection() {
      const type = pendingAddSectionTypeRef.current;
      pendingAddSectionTypeRef.current = null;
      if (type) {
        onAddSection?.(type);
      }
    }

    return (
      <div ref={ref} className={cn("flex min-w-0 flex-col gap-4", className)} {...props}>
        {children}

        {mode === "edit" && leadingActions ? leadingActions : null}

        {canAddSection ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="secondary"
                className="h-9 w-full rounded-lg bg-secondary px-4 font-medium text-foreground shadow-none"
              >
                <PlusIcon className="size-4" />
                {addSectionLabel}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="center"
              className="min-w-[260px] p-1"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                flushQueuedAddSection();
              }}
            >
              {fieldTypes.map((type, index) => (
                <React.Fragment key={type.id}>
                  {index > 0 && fieldTypes[index - 1]?.group !== type.group ? <DropdownMenuSeparator /> : null}
                  <DropdownMenuItem onSelect={() => queueAddSection(type)}>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{type.label}</span>
                      {type.description ? <span className="truncate text-xs text-muted-foreground">{type.description}</span> : null}
                    </span>
                  </DropdownMenuItem>
                </React.Fragment>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    );
  },
);
KeyForm.displayName = "KeyForm";

export { KeySection, type KeySectionProps, type KeySectionVariant } from "./key-section.js";
export {
  KeyField,
  KeyFieldCopyIcon,
  KeyFieldCopySuccessIcon,
  keyFieldTypeOptions,
  type KeyFieldProps,
  type KeyFieldTypeOption,
  type KeyFieldValueTransformContext,
  type KeyFormMode,
} from "./key-field.js";
