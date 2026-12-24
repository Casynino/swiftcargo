"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * A WIDE SHEET, SHOWN WHOLE ON A NARROW SCREEN.
 *
 * A packing list is a ledger of a dozen columns laid out for A4. Squeezed into
 * a phone its columns ran into one another and the right-hand ones were cut
 * off. It cannot be stacked the way a bill can — a row is only readable as a
 * row — so the sheet keeps its paper width and is scaled down to the screen,
 * the way a PDF opens: all of it in view, and a pinch reads the small print.
 *
 * Printing ignores the scale; the sheet's own print rules size the paper.
 */
export function FitSheet({ width, children }: { width: number; children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const fit = () => setScale(Math.min(1, el.clientWidth / width));
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, [width]);

  return (
    <div ref={frame}>
      <div className="fit-sheet" style={scale < 1 ? { width, zoom: scale } : undefined}>
        {children}
      </div>
    </div>
  );
}
