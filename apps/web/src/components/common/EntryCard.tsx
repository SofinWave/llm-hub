import type { ReactNode } from "react";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

/** Lays `EntryCard`s out at one width and one height. */
export function EntryGrid({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <ul
      aria-label={label}
      className="grid auto-rows-fr gap-4 sm:grid-cols-2 xl:grid-cols-3"
    >
      {children}
    </ul>
  );
}

/** One entry of a list; a click anywhere on it opens the entry. */
export function EntryCard({
  title,
  openLabel,
  badge,
  onOpen,
  children,
}: {
  title: string;
  /** What the click does, for screen readers. */
  openLabel: string;
  badge?: ReactNode;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <li className="min-w-0">
      <Card
        size="sm"
        className="relative h-full transition-colors has-[button:focus-visible]:ring-2 has-[button:focus-visible]:ring-ring hover:bg-muted/40"
      >
        <CardHeader>
          <CardTitle className="flex h-6 min-w-0 items-center">
            <button
              type="button"
              aria-label={openLabel}
              title={title}
              className="cursor-pointer truncate text-left outline-none after:absolute after:inset-0"
              onClick={onOpen}
            >
              {title}
            </button>
          </CardTitle>
          <CardAction className="h-6">{badge}</CardAction>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col gap-3">
          {children}
        </CardContent>
      </Card>
    </li>
  );
}
