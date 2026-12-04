import React from "react";

export function Button({
  children,
  type = "button",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type={type} {...props}>
      {children}
    </button>
  );
}

export const Input = React.forwardRef(function Input(
  props: React.InputHTMLAttributes<HTMLInputElement>,
  ref: React.Ref<HTMLInputElement>,
) {
  return <input ref={ref} {...props} />;
});

export function Spinner() {
  return <span data-testid="spinner" />;
}

export function Switch({
  checked,
  disabled,
  onCheckedChange,
  ...props
}: {
  checked?: boolean;
  disabled?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  size?: string;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked ? "true" : "false"}
      disabled={disabled}
      onClick={() => onCheckedChange?.(!checked)}
      {...props}
    />
  );
}

export function Alert({ children }: { children?: React.ReactNode; variant?: string }) {
  return <div role="alert">{children}</div>;
}

export function AlertDescription({ children }: { children?: React.ReactNode }) {
  return <div>{children}</div>;
}

export function AlertTitle({ children }: { children?: React.ReactNode }) {
  return <div>{children}</div>;
}

export function SettingsRow({
  label,
  description,
  children,
}: {
  label?: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  border?: boolean;
  controlClassName?: string;
  stackOnMobile?: boolean;
}) {
  return (
    <div>
      {label ? <div>{label}</div> : null}
      {description ? <div>{description}</div> : null}
      {children}
    </div>
  );
}

export function ScrollArea({ children, className }: { children?: React.ReactNode; className?: string }) {
  return <div className={className}>{children}</div>;
}

export function Select({
  children,
  value,
  onValueChange,
}: {
  children?: React.ReactNode;
  value?: string;
  onValueChange?: (value: string) => void;
}) {
  return (
    <div data-testid="select" data-value={value}>
      {React.Children.map(children, (child) =>
        React.isValidElement(child)
          ? React.cloneElement(child as React.ReactElement<{ onValueChange?: (v: string) => void }>, {
              onValueChange,
            })
          : child,
      )}
    </div>
  );
}

export function SelectTrigger({ children, className }: { children?: React.ReactNode; className?: string }) {
  return <div className={className}>{children}</div>;
}

export function SelectValue() {
  return <span />;
}

export function SelectContent({
  children,
  onValueChange,
}: {
  children?: React.ReactNode;
  align?: string;
  onValueChange?: (value: string) => void;
}) {
  return (
    <div>
      {React.Children.map(children, (child) =>
        React.isValidElement(child)
          ? React.cloneElement(child as React.ReactElement<{ onValueChange?: (v: string) => void }>, {
              onValueChange,
            })
          : child,
      )}
    </div>
  );
}

export function SelectItem({
  children,
  value,
  onValueChange,
}: {
  children?: React.ReactNode;
  value: string;
  onValueChange?: (value: string) => void;
}) {
  return (
    <button type="button" onClick={() => onValueChange?.(value)}>
      {children}
    </button>
  );
}

export function cn(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}

export function normalizeThemePreference(value: string | null | undefined) {
  return value === "light" || value === "dark" || value === "auto" ? value : "auto";
}

export function parseAccentTintEnabled(value: string | null | undefined) {
  return value !== "0" && value !== "false";
}

export const PAGE_BACKGROUND_GRADIENT_LIGHT = "linear-gradient(white, white)";

export function DevicePersonalizationIcon(props: React.SVGProps<SVGSVGElement>) {
  return <svg {...props} />;
}

export function DeviceSecurityIcon(props: React.SVGProps<SVGSVGElement>) {
  return <svg {...props} />;
}

export function DeviceUnlockIcon(props: React.SVGProps<SVGSVGElement>) {
  return <svg {...props} />;
}

export type ThemePreference = "light" | "dark" | "auto";
