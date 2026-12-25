import { useMutation } from "@tanstack/react-query";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { type FormEvent, useId } from "react";
import { LanguageCard, ThemeCard } from "@/components/AppearanceCards";
import { PasswordInput } from "@/components/common/PasswordInput";
import { RequiredMark } from "@/components/common/RequiredMark";
import { ErrorBanner } from "@/components/ErrorBanner";
import { PageHeader } from "@/components/PageHeader";
import { SectionCard } from "@/components/SectionCard";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";
import { type CollectorStatus, saveConnection } from "./api";
import { useRefresh } from "./status";
import { WithStatus } from "./WithStatus";

export function SettingsPage() {
  return (
    <>
      <PageHeader
        title={t("Settings")}
        description={t("Your hub account, and how this app looks.")}
      />
      <WithStatus>{(status) => <Account status={status} />}</WithStatus>
      <ThemeCard />
      <LanguageCard />
    </>
  );
}

/** The hub this machine reports to, and the key that says whose usage it is. */
function Account({ status }: { status: CollectorStatus }) {
  const id = useId();
  const refresh = useRefresh();
  const { config } = status;
  const save = useMutation({ mutationFn: saveConnection, onSuccess: refresh });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const field = (name: string) =>
      String(new FormData(form).get(name) ?? "").trim();
    save.mutate(
      {
        server_url: field("server_url"),
        api_key: field("api_key"),
        machine_name: field("machine_name"),
      },
      {
        onSuccess: () => {
          const key = form.elements.namedItem("api_key");
          if (key instanceof HTMLInputElement) key.value = "";
        },
      },
    );
  };

  return (
    <SectionCard
      title={t("Account")}
      description={t(
        "Create a key with only the usage.ingest permission in the hub's web UI, under Keys.",
      )}
    >
      {status.config_error && (
        <ErrorBanner
          title={t("The config file could not be read. Saving replaces it.")}
          error={status.config_error}
        />
      )}
      {status.warnings.map((warning) => (
        <Alert key={warning}>
          <TriangleAlert aria-hidden />
          <AlertDescription>{warning}</AlertDescription>
        </Alert>
      ))}
      <form className="space-y-4" onSubmit={submit}>
        <div className="space-y-2">
          <div className="flex items-center gap-1">
            <Label htmlFor={`${id}-url`}>{t("Hub URL")}</Label>
            <RequiredMark />
          </div>
          <Input
            id={`${id}-url`}
            name="server_url"
            type="url"
            required
            placeholder="https://hub.example.com"
            defaultValue={config?.server_url}
          />
        </div>
        <div className="space-y-2">
          <div className="flex items-center gap-1">
            <Label htmlFor={`${id}-key`}>{t("Virtual key")}</Label>
            {!config && <RequiredMark />}
          </div>
          <PasswordInput
            id={`${id}-key`}
            name="api_key"
            autoComplete="off"
            required={!config}
            placeholder={
              config ? t("Leave empty to keep the saved key") : "sk-hub-…"
            }
          />
        </div>
        <div className="space-y-2">
          <div className="flex items-center gap-1">
            <Label htmlFor={`${id}-machine`}>{t("Machine name")}</Label>
            <RequiredMark />
          </div>
          <Input
            id={`${id}-machine`}
            name="machine_name"
            required
            aria-describedby={`${id}-machine-hint`}
            defaultValue={config?.machine_name ?? status.hostname ?? ""}
          />
          <p
            id={`${id}-machine-hint`}
            className="text-muted-foreground text-xs"
          >
            {t("Names this machine on the hub.")}
          </p>
        </div>
        {save.error && (
          <ErrorBanner title={t("Not saved")} error={save.error} />
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? t("Checking the hub…") : t("Test and save")}
          </Button>
          <p role="status" className="flex items-center gap-1.5 text-sm">
            {save.isSuccess && (
              <>
                <CircleCheck aria-hidden className="size-4 text-success" />
                {t("Connected. Settings saved.")}
              </>
            )}
          </p>
        </div>
      </form>
      <p className="break-all text-muted-foreground text-xs">
        {t("Config file: {path}", { path: status.config_path })}
      </p>
    </SectionCard>
  );
}
