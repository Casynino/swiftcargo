import type { CSSProperties, ElementType, HTMLAttributes, ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * How wide a figure is, in ems of its own type size.
 *
 * Measured on the app's own face at bold weight: a digit, a capital, a comma
 * and a space are very different widths, so counting characters alone puts
 * "TZS 571,434,212" a fifth too wide and "100%" too narrow. A monospaced
 * figure is the same for every character.
 */
function emWidth(text: string, mono: boolean): number {
  let width = 0;
  for (const ch of text) {
    if (mono) width += 0.61;
    else if (ch >= "0" && ch <= "9") width += 0.65;
    else if (ch === "," || ch === "." || ch === " " || ch === "\u00a0" || ch === ":" || ch === "'") width += 0.29;
    else if (ch >= "A" && ch <= "Z") width += 0.72;
    else if (ch === "%") width += 1.02;
    else if (ch >= "a" && ch <= "z") width += 0.6;
    else width += 0.68;
  }
  /* A little air: a figure that exactly fills its box reads as touching it. */
  return Math.max(width * 1.04, 1);
}

/**
 * A FIGURE THAT ALWAYS FITS ITS BOX, ON ONE LINE.
 *
 * A money figure in a tile is the one thing on the screen that must be read
 * whole. Cut short with "…" it is no figure at all, and broken over two lines
 * its last digit sits alone underneath where a clerk reads it as a second
 * number. So the figure is drawn at the size its classes ask for when that
 * fits, and otherwise at the largest size that does — worked out by the
 * browser from the width of the box (a container query unit), with no script
 * and nothing to flash on load.
 *
 * The outer element keeps every class it was given and becomes the box the
 * size is measured against; it must be free to take the width on offer — a
 * block in the flow, a grid cell, or a flex item with `flex-1` — never one
 * that shrinks to its content, because a measured box has no content width.
 *
 * `text` is what is measured when the children are not a plain string (an
 * animated number, a figure with a unit beside it).
 */
export function Fit({
  as,
  text,
  mono = false,
  className,
  children,
  ...rest
}: {
  as?: ElementType;
  text?: string;
  mono?: boolean;
  className?: string;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLElement>, "children" | "className">) {
  const Tag: ElementType = as ?? "p";
  const measured =
    text ??
    (typeof children === "string" || typeof children === "number"
      ? String(children)
      : Array.isArray(children)
        ? children.filter((c) => typeof c === "string" || typeof c === "number").join("")
        : "");
  return (
    <Tag className={cn("fit-box", className)} {...rest}>
      <span className="fit-text" style={{ "--fit": emWidth(measured, mono).toFixed(2) } as CSSProperties}>
        {children}
      </span>
    </Tag>
  );
}
