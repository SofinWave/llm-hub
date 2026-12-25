import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { type FormEvent, useState } from "react";
import {
  useCreateUser,
  usePermissionCatalogue,
  useRevokeKey,
  useRoles,
  useUpdateUser,
  useUserKeys,
  useUsers,
} from "@/api/queries";
import type { components } from "@/api/schema";
import { useCan } from "@/auth/session";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PasswordInput } from "@/components/common/PasswordInput";
import { ErrorBanner } from "@/components/ErrorBanner";
import { notifySaved } from "@/components/notify";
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
import { USER_HELP } from "./formHelp";
import { keyStatus } from "./keys";
import { RolesField } from "./RolesField";

type Schemas = components["schemas"];
type User = Schemas["UserPayload"];

const MIN_PASSWORD = 8;
/** Seeded by the hub: what someone who only uses it needs. */
const USER_ROLE = "user";

function Names({ names }: { names: string[] }) {
  if (names.length === 0)
    return <span className="text-muted-foreground">-</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {names.map((n) => (
        <Badge key={n} variant="outline" className="font-mono text-xs">
          {n}
        </Badge>
      ))}
    </div>
  );
}

function PasswordField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <Field
      label={label}
      help={USER_HELP.password}
      required
      hint={t("At least {n} characters.", { n: MIN_PASSWORD })}
    >
      {(id, describedBy) => (
        <PasswordInput
          id={id}
          aria-describedby={describedBy}
          autoComplete="new-password"
          minLength={MIN_PASSWORD}
          required
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

type AccessOptions = { roleNames: string[]; catalogue: string[] };

function AccessFields({
  roleNames,
  catalogue,
  roles,
  onRoles,
  permissions,
  onPermissions,
}: AccessOptions & {
  roles: string[];
  onRoles: (next: string[]) => void;
  permissions: string[];
  onPermissions: (next: string[]) => void;
}) {
  return (
    <>
      <RolesField options={roleNames} value={roles} onChange={onRoles} />
      <PermissionPicker
        options={catalogue}
        value={permissions}
        onChange={onPermissions}
      />
    </>
  );
}

function CreateUserDialog({
  onClose,
  ...options
}: AccessOptions & { onClose: () => void }) {
  const create = useCreateUser();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  // Most people only use the hub, so that is where a new user starts.
  const [chosen, setRoles] = useState<string[]>();
  const roles =
    chosen ?? options.roleNames.filter((name) => name === USER_ROLE);
  const [permissions, setPermissions] = useState<string[]>([]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate(
      { username: username.trim(), password, roles, permissions },
      { onSuccess: onClose },
    );
  };

  return (
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{t("Add user")}</DialogTitle>
        <DialogDescription>
          {t("Roles and direct permissions add up.")}
        </DialogDescription>
      </DialogHeader>
      <FieldHelpProvider>
        <form className="space-y-4" onSubmit={submit}>
          <Field label={t("Username")} help={USER_HELP.username} required>
            {(id) => (
              <Input
                id={id}
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            )}
          </Field>
          <PasswordField
            label={t("Password")}
            value={password}
            onChange={setPassword}
          />
          <AccessFields
            {...options}
            roles={roles}
            onRoles={setRoles}
            permissions={permissions}
            onPermissions={setPermissions}
          />
          {create.error && (
            <ErrorBanner error={create.error} title={t("Not saved")} />
          )}
          <DialogFooter>
            <Button
              type="submit"
              disabled={create.isPending || !username.trim()}
            >
              {t("Save")}
            </Button>
          </DialogFooter>
        </form>
      </FieldHelpProvider>
    </DialogContent>
  );
}

/** One user: what they are, what can be done to them, and their access. */
function UserDialog({
  user,
  onClose,
  ...options
}: AccessOptions & { user: User; onClose: () => void }) {
  const access = useUpdateUser();
  const active = useUpdateUser();
  const [roles, setRoles] = useState(user.roles);
  const [permissions, setPermissions] = useState(user.permissions);
  const canRead = useCan("usage.read");
  const canReadAll = useCan("usage.read_all");
  const seesUsage = canRead && canReadAll;
  const [resetting, setResetting] = useState(false);

  if (resetting)
    return <ResetPassword user={user} onDone={() => setResetting(false)} />;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    access.mutate(
      { id: user.id, body: { roles, permissions } },
      { onSuccess: onClose },
    );
  };

  return (
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          {user.username}
          <ActiveBadge user={user} />
        </DialogTitle>
        <DialogDescription>
          {t("Roles and direct permissions add up.")}
        </DialogDescription>
      </DialogHeader>
      <dl className="grid gap-3 sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">{t("Created")}</dt>
          <dd>{formatDateTime(user.created_at_ms)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("Last login")}</dt>
          <dd>{lastLogin(user)}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap gap-2 border-b pb-4">
        <Button size="sm" variant="outline" onClick={() => setResetting(true)}>
          {t("Reset password")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={active.isPending}
          onClick={() =>
            active.mutate({ id: user.id, body: { is_active: !user.is_active } })
          }
        >
          {user.is_active ? t("Deactivate") : t("Activate")}
        </Button>
        {seesUsage && (
          <Button size="sm" variant="outline" asChild>
            <Link to="/admin/usage" search={{ user: user.id }}>
              {t("View usage")}
            </Link>
          </Button>
        )}
      </div>
      {active.error && (
        <ErrorBanner error={active.error} title={t("Not saved")} />
      )}
      <UserKeys user={user} />
      <FieldHelpProvider>
        <form className="space-y-4" onSubmit={submit}>
          <AccessFields
            {...options}
            roles={roles}
            onRoles={setRoles}
            permissions={permissions}
            onPermissions={setPermissions}
          />
          {access.error && (
            <ErrorBanner error={access.error} title={t("Not saved")} />
          )}
          <DialogFooter>
            <Button type="submit" disabled={access.isPending}>
              {t("Save")}
            </Button>
          </DialogFooter>
        </form>
      </FieldHelpProvider>
    </DialogContent>
  );
}

/** The user's keys, to look at and revoke; only they can make one. */
function UserKeys({ user }: { user: User }) {
  const { data, error, refetch } = useUserKeys(user.id);
  const revoke = useRevokeKey();
  const [revoking, setRevoking] = useState<Schemas["ApiKeyPayload"] | null>(
    null,
  );
  const now = Date.now();
  return (
    <section aria-label={t("Keys")} className="space-y-2 border-b pb-4">
      <h3 className="font-medium text-sm">{t("Keys")}</h3>
      {error && <ErrorBanner error={error} onRetry={() => void refetch()} />}
      {data?.length === 0 && (
        <p className="text-muted-foreground text-sm">{t("No keys yet")}</p>
      )}
      <ul className="max-h-44 divide-y overflow-y-auto">
        {data?.map((key) => (
          <li
            key={key.id}
            className="flex items-center justify-between gap-3 py-2"
          >
            <div className="min-w-0">
              <p className="truncate text-sm">{key.name}</p>
              <p className="text-muted-foreground text-xs">
                {key.last_used_at_ms == null
                  ? t("Never used")
                  : t("Last used {when}", {
                      when: formatDateTime(key.last_used_at_ms),
                    })}
              </p>
            </div>
            {key.revoked_at_ms == null ? (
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
            ) : (
              <Badge variant="outline">{keyStatus(key, now)}</Badge>
            )}
          </li>
        ))}
      </ul>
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
    </section>
  );
}

/** Takes the detail's place in the dialog, and gives it back when done. */
function ResetPassword({ user, onDone }: { user: User; onDone: () => void }) {
  const update = useUpdateUser();
  const [password, setPassword] = useState("");

  const submit = (e: FormEvent) => {
    e.preventDefault();
    update.mutate(
      { id: user.id, body: { password } },
      {
        onSuccess: () => {
          notifySaved(t("Password"));
          onDone();
        },
      },
    );
  };

  return (
    <DialogContent className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>
          {t("Reset password for {username}", { username: user.username })}
        </DialogTitle>
        <DialogDescription>
          {t("The user signs in with the new password next time.")}
        </DialogDescription>
      </DialogHeader>
      <FieldHelpProvider>
        <form className="space-y-4" onSubmit={submit}>
          <PasswordField
            label={t("New password")}
            value={password}
            onChange={setPassword}
          />
          {update.error && (
            <ErrorBanner error={update.error} title={t("Not saved")} />
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onDone}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={update.isPending}>
              {t("Save")}
            </Button>
          </DialogFooter>
        </form>
      </FieldHelpProvider>
    </DialogContent>
  );
}

function ActiveBadge({ user }: { user: User }) {
  return (
    <Badge variant={user.is_active ? "secondary" : "outline"}>
      {user.is_active ? t("Active") : t("Inactive")}
    </Badge>
  );
}

const lastLogin = (user: User) =>
  user.last_login_at_ms == null
    ? t("Never signed in")
    : formatDateTime(user.last_login_at_ms);

function UsersSection(options: AccessOptions) {
  const { data, error, isPending, refetch } = useUsers();
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  // Read from the list, so the open dialog follows a change of status.
  const opened = data?.find((u) => u.id === openId);

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("Users")}
        description={t("Who can sign in, and what they can do.")}
        actions={
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus aria-hidden />
            {t("Add user")}
          </Button>
        }
      />
      {error && <ErrorBanner error={error} onRetry={() => void refetch()} />}
      {isPending && !error && <PageSkeleton rows={1} />}
      {data && (
        <Card className="py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Username")}</TableHead>
                <TableHead>{t("Status")}</TableHead>
                <TableHead>{t("Roles")}</TableHead>
                <TableHead>{t("Permissions")}</TableHead>
                <TableHead>{t("Last login")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.map((u) => (
                <TableRow
                  key={u.id}
                  className="cursor-pointer"
                  onClick={() => setOpenId(u.id)}
                >
                  <TableCell>
                    {/* For the keyboard; its click reaches the row. */}
                    <button
                      type="button"
                      className="rounded-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {u.username}
                    </button>
                  </TableCell>
                  <TableCell>
                    <ActiveBadge user={u} />
                  </TableCell>
                  <TableCell>
                    <Names names={u.roles} />
                  </TableCell>
                  <TableCell>
                    <Names names={u.permissions} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {lastLogin(u)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
      <Dialog open={creating} onOpenChange={setCreating}>
        {creating && (
          <CreateUserDialog {...options} onClose={() => setCreating(false)} />
        )}
      </Dialog>
      <Dialog
        open={opened !== undefined}
        onOpenChange={(open) => !open && setOpenId(null)}
      >
        {opened && (
          <UserDialog
            key={opened.id}
            {...options}
            user={opened}
            onClose={() => setOpenId(null)}
          />
        )}
      </Dialog>
    </div>
  );
}

export function UsersScreen() {
  const roles = useRoles();
  const catalogue = usePermissionCatalogue();
  return (
    <>
      {roles.error && (
        <ErrorBanner error={roles.error} onRetry={() => void roles.refetch()} />
      )}
      <UsersSection
        roleNames={(roles.data ?? []).map((r) => r.name)}
        catalogue={catalogue.data ?? []}
      />
    </>
  );
}
