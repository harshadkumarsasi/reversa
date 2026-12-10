"use client";

import { useState } from "react";
import { short } from "@/lib/format";
import { useToast } from "./Toast";

/**
 * A long hash or address, shortened with the full value on hover, and a copy button. Never wraps or overflows:
 * the short form is what is shown, the whole value is what is copied.
 */
export function Hash({ value, label, head = 8, tail = 6, className = "" }: { value: string; label: string; head?: number; tail?: number; className?: string }) {
  const toast = useToast();
  const [done, setDone] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
      toast.show({ kind: "success", title: "Copied", body: label });
    } catch {
      toast.show({ kind: "error", title: "Could not copy", body: "Select the text and copy it by hand." });
    }
  }

  return (
    <span className={`hash ${className}`.trim()}>
      <span className="mono hash-text" title={value}>
        {short(value, head, tail)}
      </span>
      <button type="button" className="copy-btn" onClick={copy} aria-label={`Copy ${label}`}>
        {done ? (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5 12l5 5L20 7" />
          </svg>
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="9" y="9" width="11" height="11" rx="2" />
            <path d="M5 15V6a2 2 0 0 1 2-2h9" />
          </svg>
        )}
      </button>
    </span>
  );
}
