import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";

/** Leads from a detail page to the list it belongs to. */
export function BackLink({ to, label }: { to: string; label: string }) {
  return (
    <Link
      to={to}
      className="flex w-fit items-center gap-1 text-muted-foreground text-sm hover:text-foreground"
    >
      <ArrowLeft className="size-4" aria-hidden />
      {label}
    </Link>
  );
}
