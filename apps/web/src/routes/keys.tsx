import { KeyRound, Plus } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useCreateKey, useKeys, useRevokeKey, useRoles } from "@/api/queries";
import type { components } from "@/api/schema";
import { useCan, useMe } from "@/auth/session";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ListEmpty } from "@/components/ListEmpty";
import { notifyKeyNotCreated } from "@/components/notify";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { PermissionPicker } from "@/components/PermissionPicker";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { t } from "@/i18n";
import { formatDateTime } from "@/lib/format";
import { FieldHelpProvider } from "./accounts/FieldHelpPanel";
import { Field } from "./accounts/fields";
import { KEY_HELP } from "./formHelp";
import { RolesField } from "./RolesField";

type Schemas = components["schemas"];
type Key = Schemas["ApiKeyPayload"];

const when = (ms?: number | null, none = "-") =>
  ms == null ? none : formatDateTime(ms);

export function keyStatus(key: Key, now: number) {
  if (key.revoked_at_ms != null) return t("Revoked");
  if (key.expires_at_ms != null && key.expires_at_ms <= now)
    return t("Expired");
  return t("Active");
}

/** End of the chosen local day, in epoch ms; undefined for no date. */
function expiryMs(date: string): number | undefined {
  if (!date) return undefined;
  const ms = new Date(`${date}T23:59:59`).getTime();
  return Number.isNaN(ms) ? undefined : ms;
}

function CreateKeyDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: me } = useMe();
  const canListRoles = useCan("users.manage");
  const roles = useRoles(open && canListRoles);
  const create = useCreateKey();
  const [name, setName] = useState("");
  const [expires, setExpires] = useState("");
  const [roleNames, setRoleNames] = useState<string[]>([]);
  const [permissions, setPermissions] = useState<string[]>([]);
  /** The request this form is waiting for; null once the form is closed. */
  const current = useRef<object | null>(null);
  useEffect(
    () => () => {
      current.current = null;
    },
    [],
  );

  const reset = () => {
    setName("");
    setExpires("");
    setRoleNames([]);
    setPermissions([]);
    create.reset();
    current.current = null;
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const attempt = {};
    current.current = attempt;
    const request = {
      name: name.trim(),
      expires_at_ms: expiryMs(expires),
      roles: roleNames,
      permissions,
    };
    create.mutateAsync(request).then(
      () => {
        if (current.current !== attempt) return;
        reset();
        onOpenChange(false);
      },
      (error) => {
        // While its form is open, the form shows the error.
        if (current.current !== attempt)
          notifyKeyNotCreated(request.name, error);
      },
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("Create key")}</DialogTitle>
          <DialogDescription>
            {t("A key can only get permissions you hold yourself.")}
          </DialogDescription>
        </DialogHeader>
        <FieldHelpProvider>
          <form className="space-y-4" onSubmit={submit}>
            <Field label={t("Name")} help={KEY_HELP.name} required>
              {(id) => (
                <Input
                  id={id}
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              )}
            </Field>
            <Field label={t("Expires (optional)")} help={KEY_HELP.expires}>
              {(id) => (
                <Input
                  id={id}
                  type="date"
                  value={expires}
                  onChange={(e) => setExpires(e.target.value)}
                />
              )}
            </Field>
            {canListRoles && (
              <RolesField
                options={(roles.data ?? []).map((r) => r.name)}
                value={roleNames}
                onChange={setRoleNames}
              />
            )}
            <PermissionPicker
              options={me?.permissions ?? []}
              value={permissions}
              onChange={setPermissions}
            />
            {create.error && (
              <ErrorBanner error={create.error} title={t("Not created")} />
            )}
            <DialogFooter>
              <Button type="submit" disabled={!name.trim() || create.isPending}>
                {t("Create")}
              </Button>
            </DialogFooter>
          </form>
        </FieldHelpProvider>
      </DialogContent>
    </Dialog>
  );
}

export function KeysScreen() {
  const { data, error, isPending, refetch } = useKeys();
  const revoke = useRevokeKey();
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<Key | null>(null);
  const now = Date.now();

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("Keys")}
        description={t("Virtual keys for /v1 requests.")}
        actions={
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus aria-hidden />
            {t("Create key")}
          </Button>
        }
      />

      {error && <ErrorBanner error={error} onRetry={() => void refetch()} />}
      {isPending && !error && <PageSkeleton rows={2} />}

      {data && data.length === 0 && (
        <ListEmpty
          icon={KeyRound}
          title={t("No keys yet")}
          description={t("Create one to call the proxy.")}
        />
      )}

      {data && data.length > 0 && (
        <Card className="py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Name")}</TableHead>
                <TableHead>{t("Prefix")}</TableHead>
                <TableHead>{t("Created")}</TableHead>
                <TableHead>{t("Last used")}</TableHead>
                <TableHead>{t("Expires")}</TableHead>
                <TableHead>{t("Status")}</TableHead>
                <TableHead>
                  <span className="sr-only">{t("Actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.map((key) => {
                const status = keyStatus(key, now);
                return (
                  <TableRow key={key.id}>
                    <TableCell className="font-medium">{key.name}</TableCell>
                    <TableCell className="font-mono text-xs">
                      sk-hub-
                      {key.prefix}…
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {when(key.created_at_ms)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {when(key.last_used_at_ms, t("Never used"))}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {when(key.expires_at_ms, t("Never"))}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          status === t("Active") ? "secondary" : "outline"
                        }
                      >
                        {status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {key.revoked_at_ms == null && (
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={t("Revoke {name}", { name: key.name })}
                          onClick={() => {
                            revoke.reset();
                            setRevoking(key);
                          }}
                        >
                          {t("Revoke")}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      <CreateKeyDialog open={creating} onOpenChange={setCreating} />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={t("Revoke {name}?", { name: revoking?.name ?? "key" })}
        description={t("Requests with this key stop working right away.")}
        confirmLabel={t("Revoke")}
        destructive
        pending={revoke.isPending}
        error={revoke.error}
        errorTitle={t("Not revoked")}
        onConfirm={() => {
          if (revoking)
            revoke.mutate(revoking.id, { onSuccess: () => setRevoking(null) });
        }}
      />
    </div>
  );
}
