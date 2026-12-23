import { CircleAlert } from "lucide-react";
import { errorText } from "@/api/errors";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";

type ErrorBannerProps = {
  error: unknown;
  title?: string;
  onRetry?: () => void;
};

export function ErrorBanner({
  error,
  title = t("Request failed"),
  onRetry,
}: ErrorBannerProps) {
  return (
    <Alert variant="destructive">
      <CircleAlert aria-hidden />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{errorText(error)}</AlertDescription>
      {onRetry && (
        <AlertAction>
          <Button size="sm" variant="outline" onClick={onRetry}>
            {t("Retry")}
          </Button>
        </AlertAction>
      )}
    </Alert>
  );
}
