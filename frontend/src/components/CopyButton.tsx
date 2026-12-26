import { useState } from "react";

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [result, setResult] = useState<"copied" | "failed">();

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult("copied");
    } catch {
      setResult("failed");
    }
    setTimeout(() => setResult(undefined), 2_000);
  }

  return (
    <button type="button" onClick={copy} aria-live="polite">
      {result === "copied" ? "Copied" : result === "failed" ? "Select and copy manually" : label}
    </button>
  );
}
