import { useEffect, useState } from "react";

const TYPING_PAUSE_MS = 300;

export function IssueSearch({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value);

  // Follow the address when it changes from outside, such as with the back button.
  // Not when it only catches up with what was typed here, or letters typed meanwhile would be lost.
  const [lastValue, setLastValue] = useState(value);
  const [sent, setSent] = useState<string>();
  if (value !== lastValue) {
    setLastValue(value);
    setSent(undefined);
    if (value !== sent && value !== text.trim()) setText(value);
  }

  useEffect(() => {
    if (text.trim() === value) return;
    const timer = setTimeout(() => {
      setSent(text.trim());
      onChange(text.trim());
    }, TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text, value, onChange]);

  return (
    <input
      type="search"
      className="search"
      aria-label="Search issues by title"
      placeholder="Search by title"
      maxLength={200}
      value={text}
      onChange={(event) => setText(event.target.value)}
    />
  );
}
