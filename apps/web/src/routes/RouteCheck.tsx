import { Search } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { useModelRoute } from "@/api/queries";
import { RequiredMark } from "@/components/common/RequiredMark";
import { ErrorBanner } from "@/components/ErrorBanner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCredentialLabel } from "@/components/useCredentialLabel";
import { t } from "@/i18n";
import { describeTargets } from "./modelsModel";

/** Asks the hub where a model name would go. Nothing is sent to a provider. */
export function RouteCheck() {
  const id = useId();
  const [name, setName] = useState("");
  const [asked, setAsked] = useState("");
  const labelOf = useCredentialLabel();
  const { data, error, refetch } = useModelRoute(asked);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setAsked(name.trim());
  };
  return (
    <Card className="gap-3 p-4">
      <form className="grid gap-1.5" onSubmit={submit}>
        <div className="flex items-center gap-1">
          <Label htmlFor={id}>{t("Where does a model name go?")}</Label>
          <RequiredMark />
        </div>
        <div className="flex gap-2">
          <Input
            id={id}
            className="max-w-sm font-mono"
            placeholder="smart"
            aria-required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Button type="submit" variant="outline" disabled={name.trim() === ""}>
            <Search aria-hidden />
            {t("Check")}
          </Button>
        </div>
      </form>
      {error && <ErrorBanner error={error} onRetry={() => void refetch()} />}
      <p role="status" className="text-sm empty:hidden">
        {data &&
          routeText(asked, {
            ...data,
            targets: data.targets.map((target) => ({
              ...target,
              credential: labelOf(target.credential),
            })),
          })}
      </p>
    </Card>
  );
}

function routeText(
  asked: string,
  route: NonNullable<ReturnType<typeof useModelRoute>["data"]>,
) {
  if (route.targets.length === 0)
    return t("Nothing serves {name}, so the hub refuses the request.", {
      name: asked,
    });
  const rule = route.model
    ? t("{name} matches the entry {model}.", {
        name: asked,
        model: route.model,
      })
    : t("{name} names a credential, so the list below is not used.", {
        name: asked,
      });
  return `${rule} ${describeTargets(route.strategy ?? "failover", route.targets)}`;
}
