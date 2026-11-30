import type { SVGProps } from "react";

function iconProps(className?: string) {
  return { className: className ?? "size-4 shrink-0", "aria-hidden": true as const };
}

export function SetupMailIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      {...iconProps(props.className)}
      {...props}
    >
      <path
        d="M2 4.66683C2 4.31321 2.14048 3.97407 2.39052 3.72402C2.64057 3.47397 2.97971 3.3335 3.33333 3.3335H12.6667C13.0203 3.3335 13.3594 3.47397 13.6095 3.72402C13.8595 3.97407 14 4.31321 14 4.66683V11.3335C14 11.6871 13.8595 12.0263 13.6095 12.2763C13.3594 12.5264 13.0203 12.6668 12.6667 12.6668H3.33333C2.97971 12.6668 2.64057 12.5264 2.39052 12.2763C2.14048 12.0263 2 11.6871 2 11.3335V4.66683Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2 4.6665L8 8.6665L14 4.6665"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SetupServerIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      {...iconProps(props.className)}
      {...props}
    >
      <path
        d="M2 4.6665C2 4.13607 2.21071 3.62736 2.58579 3.25229C2.96086 2.87722 3.46957 2.6665 4 2.6665H12C12.5304 2.6665 13.0391 2.87722 13.4142 3.25229C13.7893 3.62736 14 4.13607 14 4.6665V5.99984C14 6.53027 13.7893 7.03898 13.4142 7.41405C13.0391 7.78912 12.5304 7.99984 12 7.99984H4C3.46957 7.99984 2.96086 7.78912 2.58579 7.41405C2.21071 7.03898 2 6.53027 2 5.99984V4.6665Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M8 13.3333H4C3.46957 13.3333 2.96086 13.1226 2.58579 12.7475C2.21071 12.3725 2 11.8638 2 11.3333V10C2 9.46957 2.21071 8.96086 2.58579 8.58579C2.96086 8.21071 3.46957 8 4 8H11"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M10.6666 11.9998C10.6666 12.3535 10.8071 12.6926 11.0572 12.9426C11.3072 13.1927 11.6463 13.3332 12 13.3332C12.3536 13.3332 12.6927 13.1927 12.9428 12.9426C13.1928 12.6926 13.3333 12.3535 13.3333 11.9998C13.3333 11.6462 13.1928 11.3071 12.9428 11.057C12.6927 10.807 12.3536 10.6665 12 10.6665C11.6463 10.6665 11.3072 10.807 11.0572 11.057C10.8071 11.3071 10.6666 11.6462 10.6666 11.9998Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M12 9.6665V10.6665" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 13.3335V14.3335" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M14.0213 10.8335L13.1553 11.3335" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10.8466 12.6665L9.97998 13.1665" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.97998 10.8335L10.8466 11.3335" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M13.1553 12.6665L14.0219 13.1665" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4.66663 5.3335V5.34016" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4.66663 10.6665V10.6732" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function SetupWorkspaceIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      {...iconProps(props.className)}
      {...props}
    >
      <path d="M2 14H14" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 5.3335H6.66667" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 8H6.66667" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 10.6665H6.66667" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.33337 5.3335H10" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.33337 8H10" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.33337 10.6665H10" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
      <path
        d="M3.33337 14V3.33333C3.33337 2.97971 3.47385 2.64057 3.7239 2.39052C3.97395 2.14048 4.31309 2 4.66671 2H11.3334C11.687 2 12.0261 2.14048 12.2762 2.39052C12.5262 2.64057 12.6667 2.97971 12.6667 3.33333V14"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Shield with check — master password step. */
export function SetupShieldCheckIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      {...iconProps(props.className)}
      {...props}
    >
      <path
        d="M5.99996 8L7.33329 9.33333L9.99996 6.66667M13.3333 8.66664C13.3333 12 11 13.6666 8.22663 14.6333C8.0814 14.6825 7.92365 14.6802 7.77996 14.6266C4.99996 13.6666 2.66663 12 2.66663 8.66664V3.99997C2.66663 3.82316 2.73686 3.65359 2.86189 3.52857C2.98691 3.40355 3.15648 3.33331 3.33329 3.33331C4.66663 3.33331 6.33329 2.53331 7.49329 1.51997C7.63453 1.39931 7.8142 1.33301 7.99996 1.33301C8.18572 1.33301 8.36539 1.39931 8.50663 1.51997C9.67329 2.53997 11.3333 3.33331 12.6666 3.33331C12.8434 3.33331 13.013 3.40355 13.138 3.52857C13.2631 3.65359 13.3333 3.82316 13.3333 3.99997V8.66664Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Key — recovery key step. */
export function SetupRecoveryKeyIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      {...iconProps(props.className)}
      {...props}
    >
      <path
        d="M11.0367 2.56187L13.438 4.96321C13.6161 5.14131 13.7574 5.35276 13.8538 5.58548C13.9503 5.81821 13.9999 6.06764 13.9999 6.31954C13.9999 6.57144 13.9503 6.82087 13.8538 7.05359C13.7574 7.28631 13.6161 7.49777 13.438 7.67587L11.676 9.43787C11.4979 9.61601 11.2864 9.75731 11.0537 9.85372C10.821 9.95012 10.5716 9.99974 10.3197 9.99974C10.0678 9.99974 9.81833 9.95012 9.58561 9.85372C9.35289 9.75731 9.14144 9.61601 8.96333 9.43787L8.76267 9.23721L4.39067 13.6092C4.16915 13.8307 3.87672 13.9671 3.56467 13.9945L3.448 13.9999H2.66667C2.50338 13.9999 2.34578 13.9399 2.22375 13.8314C2.10173 13.7229 2.02377 13.5734 2.00467 13.4112L2 13.3332V12.5519C2.00008 12.2388 2.11029 11.9358 2.31133 11.6959L2.39067 11.6092L2.66667 11.3332H4V9.99987H5.33333V8.66654L6.76267 7.23721L6.562 7.03654C6.38387 6.85843 6.24256 6.64698 6.14616 6.41426C6.04975 6.18154 6.00013 5.93211 6.00013 5.68021C6.00013 5.42831 6.04975 5.17887 6.14616 4.94615C6.24256 4.71343 6.38387 4.50198 6.562 4.32387L8.324 2.56187C8.50211 2.38374 8.71356 2.24243 8.94628 2.14603C9.179 2.04962 9.42843 2 9.68033 2C9.93223 2 10.1817 2.04962 10.4144 2.14603C10.6471 2.24243 10.8586 2.38374 11.0367 2.56187Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M10 6H10.0067"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
