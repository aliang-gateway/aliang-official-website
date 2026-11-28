"use client";

/**
 * Chapter-level jump chip: scrolls back to the overview sheet and activates
 * the matching demo scenario there (via the arch-demo-goto event the
 * explorer listens for).
 */
export function DemoLinkChip({ scenario, label }: { scenario: string; label: string }) {
  return (
    <button
      className="arch-demo-link"
      onClick={() => {
        document.getElementById("overview")?.scrollIntoView({ behavior: "smooth", block: "start" });
        window.dispatchEvent(new CustomEvent("arch-demo-goto", { detail: scenario }));
      }}
    >
      <i className="arch-chip-tri" aria-hidden />
      {label}
    </button>
  );
}
