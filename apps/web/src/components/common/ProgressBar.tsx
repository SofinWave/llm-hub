export function ProgressBar({ pct, label }: { pct: number; label: string }) {
  const clamped = Math.min(100, Math.max(0, pct));
  const color =
    pct >= 80 ? "bg-destructive" : pct >= 50 ? "bg-amber-500" : "bg-primary";
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped)}
      className="h-2 w-full overflow-hidden rounded-full bg-muted"
    >
      <div className={`h-full ${color}`} style={{ width: `${clamped}%` }} />
    </div>
  );
}
