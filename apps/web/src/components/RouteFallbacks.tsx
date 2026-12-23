import { CircleAlert, Loader2 } from "lucide-react";
import { errorText } from "@/api/errors";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";

export function RoutePending() {
  return (
    <div
      role="status"
      className="flex items-center gap-2 text-muted-foreground text-sm"
    >
      <Loader2 aria-hidden className="size-4 animate-spin" />
      {t("Loading…")}
    </div>
  );
}

/** Shown when a route fails to load (typically a lazy chunk that 404s after a deploy). */
export function RouteError({
  error,
  onReload = () => window.location.reload(),
}: {
  error: unknown;
  onReload?: () => void;
}) {
  return (
    <Alert variant="destructive">
      <CircleAlert aria-hidden />
      <AlertTitle>{t("This screen failed to load")}</AlertTitle>
      <AlertDescription>{errorText(error)}</AlertDescription>
      <AlertAction>
        <Button size="sm" variant="outline" onClick={onReload}>
          {t("Reload")}
        </Button>
      </AlertAction>
    </Alert>
  );
}
