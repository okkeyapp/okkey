import { Favicon } from "@okkey/ui";
import type { SVGProps } from "react";

/** Slate-500 from the shared monogram palette — muted, not category-colored. */
const LOST_LINK_TILE_COLOR = "#64748b";

function BrokenLinkIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden {...props}>
      <path
        d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M2 2l20 20" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export type LostItemLinkFaviconProps = {
  size?: number;
  className?: string;
  alt?: string;
};

/**
 * Neutral tile for a permanently missing item link.
 * Never pass a record id here — login favicons derive a monogram from `name`.
 */
export default function LostItemLinkFavicon({
  size = 32,
  className,
  alt = "",
}: LostItemLinkFaviconProps) {
  return (
    <Favicon
      size={size}
      color={LOST_LINK_TILE_COLOR}
      className={className}
      alt={alt}
      data-testid="lost-item-link-favicon"
      icon={<BrokenLinkIcon />}
    />
  );
}
