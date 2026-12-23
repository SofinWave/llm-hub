import { FlaskConical, Pencil, Plus, Server, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  useConfig,
  useCreateCredential,
  useCredentialKinds,
  useDeleteCredential,
  useUpdateCredential,
} from "@/api/queries";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ListEmpty } from "@/components/ListEmpty";
import { OptionSelect } from "@/components/OptionSelect";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { ProviderLogo } from "@/components/ProviderLogo";
import { SecretField } from "@/components/SecretField";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { t } from "@/i18n";
import { AccountForm, type AccountFormResult } from "./AccountForm";
import {
  blankAuth,
  CREDENTIAL_MODES,
  type CredentialKindInfo,
  type CredentialMode,
  type CredentialPayload,
  credentialMode,
} from "./accountModel";
import { SignInAction } from "./SignInAction";
import {
  TestAccountDialog,
  type TestAccountResponse,
  testSummary,
} from "./TestAccountDialog";

type FormTarget = { mode: "create" } | { mode: "edit"; name: string } | null;

export function AccountsScreen() {
  const config = useConfig();
  const kindsQuery = useCredentialKinds();
  const create = useCreateCredential();
  const update = useUpdateCredential();
  const setMode = useUpdateCredential();
  const remove = useDeleteCredential();

  const [formTarget, setFormTarget] = useState<FormTarget>(null);
  const [testTarget, setTestTarget] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [lastTests, setLastTests] = useState<
    Record<string, TestAccountResponse>
  >({});

  const credentials = config.data?.credentials ?? [];
  const kinds = kindsQuery.data?.kinds ?? [];
  const kindOf = (p: CredentialPayload) => kinds.find((k) => k.kind === p.kind);
  const editing =
    formTarget?.mode === "edit"
      ? credentials.find((p) => p.name === formTarget.name)
      : undefined;
  const formMutation = formTarget?.mode === "edit" ? update : create;

  const openForm = (target: Exclude<FormTarget, null>) => {
    create.reset();
    update.reset();
    setFormTarget(target);
  };

  const save = ({ credential, keepStoredAuth }: AccountFormResult) => {
    const close = { onSuccess: () => setFormTarget(null) };
    if (formTarget?.mode === "edit") {
      update.mutate(
        {
          name: formTarget.name,
          body: { credential, keep_stored_auth: keepStoredAuth },
        },
        close,
      );
    } else {
      create.mutate(credential, close);
    }
  };

  // The toggle resends the whole credential, so base it on a fresh read:
  // the copy on screen may predate edits made in another tab or the TUI.
  const changeMode = async (p: CredentialPayload, mode: CredentialMode) => {
    const latest =
      (await config.refetch()).data?.credentials?.find(
        (c) => c.name === p.name,
      ) ?? p;
    setMode.mutate({
      name: p.name,
      body: {
        credential: {
          ...latest,
          auth: latest.auth && blankAuth(latest.auth),
          mode,
          enabled: mode !== "disabled",
        },
        keep_stored_auth: true,
      },
    });
  };

  const confirmDelete = () => {
    if (deleteTarget === null) return;
    remove.mutate(deleteTarget, { onSuccess: () => setDeleteTarget(null) });
  };

  const loadError = config.error ?? kindsQuery.error;
  const testing = credentials.find((p) => p.name === testTarget);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("Credentials")}
        description={t(
          "Upstream accounts the proxy can send requests to. Mode controls whether a credential takes traffic, is only monitored, or is off.",
        )}
        actions={
          <Button
            disabled={kinds.length === 0}
            onClick={() => openForm({ mode: "create" })}
          >
            <Plus aria-hidden />
            {t("Add credential")}
          </Button>
        }
      />

      {loadError && (
        <ErrorBanner
          error={loadError}
          onRetry={() => {
            void config.refetch();
            void kindsQuery.refetch();
          }}
        />
      )}
      {setMode.isError && (
        <ErrorBanner error={setMode.error} title={t("Mode not changed")} />
      )}

      {config.isPending && !loadError && <PageSkeleton rows={2} />}

      {config.data && credentials.length === 0 && (
        <ListEmpty
          icon={Server}
          title={t("No credentials yet")}
          description={t("Add one, then list it as a target of a model.")}
        />
      )}

      {credentials.length > 0 && (
        <Card className="py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Name")}</TableHead>
                <TableHead>{t("Kind")}</TableHead>
                <TableHead>{t("Mode")}</TableHead>
                <TableHead>{t("Auth")}</TableHead>
                <TableHead>{t("Last test")}</TableHead>
                <TableHead className="text-right">{t("Actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {credentials.map((p) => (
                <AccountRow
                  key={p.name}
                  credential={p}
                  kind={kindOf(p)}
                  lastTest={lastTests[p.name]}
                  modeBusy={setMode.isPending}
                  onMode={(mode) => changeMode(p, mode)}
                  onEdit={() => openForm({ mode: "edit", name: p.name })}
                  onTest={() => setTestTarget(p.name)}
                  onDelete={() => {
                    remove.reset();
                    setDeleteTarget(p.name);
                  }}
                />
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <Dialog
        open={formTarget !== null}
        onOpenChange={(open) => !open && setFormTarget(null)}
      >
        {formTarget && kinds.length > 0 && (
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>
                {editing
                  ? t("Edit {name}", { name: editing.name })
                  : t("Add credential")}
              </DialogTitle>
              <DialogDescription>
                {t("Fields follow the selected kind. Changes apply on save.")}
              </DialogDescription>
            </DialogHeader>
            <AccountForm
              key={formTarget.mode === "edit" ? formTarget.name : "new"}
              kinds={kinds}
              credentialNames={credentials.map((p) => p.name)}
              stored={editing}
              pending={formMutation.isPending}
              error={formMutation.error}
              onSubmit={save}
              onCancel={() => setFormTarget(null)}
            />
          </DialogContent>
        )}
      </Dialog>

      {testing && (
        <TestAccountDialog
          credentialName={testing.name}
          suggestedModel={kindOf(testing)?.suggested_test_model}
          onOpenChange={(open) => !open && setTestTarget(null)}
          onResult={(result) =>
            setLastTests((t) => ({ ...t, [testing.name]: result }))
          }
        />
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title={t("Delete credential {name}?", { name: deleteTarget ?? "" })}
        description={t(
          "The proxy stops using it immediately. This can't be undone.",
        )}
        confirmLabel={t("Delete")}
        destructive
        pending={remove.isPending}
        error={remove.error}
        errorTitle={t("Couldn't delete")}
        onConfirm={confirmDelete}
      />
    </div>
  );
}

const MODE_LABELS: Record<CredentialMode, string> = {
  enabled: t("Enabled"),
  monitor: t("Monitor"),
  disabled: t("Disabled"),
};

type AccountRowProps = {
  credential: CredentialPayload;
  kind: CredentialKindInfo | undefined;
  lastTest: TestAccountResponse | undefined;
  modeBusy: boolean;
  onMode: (mode: CredentialMode) => void;
  onEdit: () => void;
  onTest: () => void;
  onDelete: () => void;
};

function AccountRow({
  credential: p,
  kind,
  lastTest,
  modeBusy,
  onMode,
  onEdit,
  onTest,
  onDelete,
}: AccountRowProps) {
  return (
    <TableRow>
      <TableCell className="font-medium">{p.name}</TableCell>
      <TableCell>
        <span className="flex items-center gap-2">
          <ProviderLogo kind={p.kind} label={kind?.label ?? p.kind} />
          {kind?.label ?? p.kind}
        </span>
      </TableCell>
      <TableCell>
        <OptionSelect
          size="sm"
          className="w-32"
          label={t("Mode for {name}", { name: p.name })}
          value={credentialMode(p)}
          disabled={modeBusy}
          options={CREDENTIAL_MODES.map((m) => ({
            value: m,
            label: MODE_LABELS[m],
          }))}
          onChange={(m) => onMode(m as CredentialMode)}
        />
      </TableCell>
      <TableCell>
        <AuthSummary credential={p} />
      </TableCell>
      <TableCell>
        {lastTest ? (
          <Badge variant={lastTest.success ? "secondary" : "destructive"}>
            {testSummary(lastTest)}
          </Badge>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell>
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" onClick={onTest}>
            <FlaskConical aria-hidden />
            <span className="sr-only">
              {t("Test {name}", { name: p.name })}
            </span>
          </Button>
          {kind?.login_flow && (
            <SignInAction credential={p} loginFlow={kind.login_flow} />
          )}
          <Button size="sm" variant="ghost" onClick={onEdit}>
            <Pencil aria-hidden />
            <span className="sr-only">
              {t("Edit {name}", { name: p.name })}
            </span>
          </Button>
          <Button size="sm" variant="ghost" onClick={onDelete}>
            <Trash2 aria-hidden />
            <span className="sr-only">
              {t("Delete {name}", { name: p.name })}
            </span>
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}

function AuthSummary({ credential }: { credential: CredentialPayload }) {
  const auth = credential.auth;
  switch (auth.type) {
    case "api_key":
    case "bearer":
      return (
        <span className="inline-flex items-center gap-2">
          <Badge variant="outline">{auth.type}</Badge>
          <SecretField
            value={auth.value}
            label={t("secret for {name}", { name: credential.name })}
          />
        </span>
      );
    case "anthropic_oauth":
    case "openai_oauth":
      return (
        <span className="inline-flex items-center gap-2">
          <Badge variant="outline">{auth.type}</Badge>
          <span className="text-muted-foreground text-xs">
            {auth.access_token ? t("signed in") : t("not signed in")}
          </span>
        </span>
      );
  }
}
