import { Link } from "@tanstack/react-router";
import { Boxes, SquareTerminal } from "lucide-react";
import { useMyModels } from "@/api/queries";
import { useCan } from "@/auth/session";
import { CopyButton } from "@/components/CopyButton";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ListEmpty } from "@/components/ListEmpty";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { rich, t } from "@/i18n";
import { isWildcard } from "./modelsModel";

/** The model names the user may ask for; where they go is an admin's matter. */
export function MyModelsScreen() {
  const { data, error, isPending, refetch } = useMyModels();
  const manages = useCan("credentials.read");
  return (
    <div className="space-y-4">
      <PageHeader
        title={t("Models")}
        description={t("The model names you can use in your tools.")}
        actions={
          manages && (
            <Button asChild size="sm" variant="outline">
              <Link to="/admin/models">{t("Manage models")}</Link>
            </Button>
          )
        }
      />
      {error && <ErrorBanner error={error} onRetry={() => void refetch()} />}
      {isPending && !error && <PageSkeleton rows={2} />}
      {data?.length === 0 && (
        <ListEmpty
          icon={Boxes}
          title={t("No models for you yet")}
          description={t(
            "Ask someone who runs this hub to add a model or let you use one.",
          )}
        />
      )}
      {data && data.length > 0 && (
        <Card className="py-0">
          <ul className="divide-y">
            {data.map((name) => (
              <li
                key={name}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <code className="break-all text-sm">{name}</code>
                  {isWildcard(name) && (
                    <p className="text-muted-foreground text-xs">
                      {rich("Any name of this shape; {star} is any text.", {
                        star: <code>*</code>,
                      })}
                    </p>
                  )}
                </div>
                {!isWildcard(name) && (
                  <div className="flex gap-2">
                    <CopyButton
                      value={name}
                      label={t("Copy {label}", { label: name })}
                    />
                    <Button asChild size="sm" variant="outline">
                      <Link to="/connect" search={{ model: name }}>
                        <SquareTerminal aria-hidden />
                        {t("Connect a tool")}
                      </Link>
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
