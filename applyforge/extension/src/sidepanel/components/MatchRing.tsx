import type { CSSProperties } from "react";

export const fitWord = (score: number): string => (score >= 70 ? "Strong fit" : score >= 40 ? "Fair fit" : "Stretch");

export function MatchRing({ score }: { score: number }) {
  const value = Math.max(0, Math.min(100, Math.round(score)));
  return (
    <div className="ring" style={{ "--to": value } as CSSProperties} role="img" aria-label={`Match ${value} out of 100: ${fitWord(value)}`}>
      <strong>{value}</strong>
      <span>{fitWord(value)}</span>
    </div>
  );
}
