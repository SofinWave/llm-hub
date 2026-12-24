import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { Plus, ShieldCheck } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import {
  useCreateRole,
  useDeleteRole,
  usePermissionCatalogue,
  useRoles,
  useUpdateRole,
  useUsers,
} from "@/api/queries";
import { BackLink } from "@/components/BackLink";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ListEmpty } from "@/components/ListEmpty";
import { notifySaved } from "@/components/notify";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { PermissionPicker } from "@/components/PermissionPicker";
import { SaveBar } from "@/components/SaveBar";
import { SectionCard } from "@/components/SectionCard";
import { UnsavedGuard } from "@/components/UnsavedGuard";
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
import { useSectionDraft } from "@/components/useSectionDraft";
import { t } from "@/i18n";
import { describePermission } from "@/lib/permissions";
import { PermissionList, UserList } from "./accessLists";
import { FieldHelpProvider } from "./accounts/FieldHelpPanel";
import { Field } from "./accounts/fields";
import { ROLE_HELP } from "./formHelp";

/** The role the server refuses to change or delete. */
const ADMIN_ROLE = "admin";

function CreateRoleDialog({ onClose }: { onClose: () => void }) {
  const create = useCreateRole();
  const catalogue = usePermissionCatalogue();
  const [name, setName] = useState("");
  const [permissions, setPermissions] = useState<string[]>([]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate({ name: name.trim(), permissions }, { onSuccess: onClose });
  };

  return (
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{t("Add role")}</DialogTitle>
        <DialogDescription>
          {t("Users with this role get these permissions.")}
        </DialogDescription>
      </DialogHeader>
      <FieldHelpProvider>
        <form className="space-y-4" onSubmit={submit}>
          <Field label={t("Name")} help={ROLE_HELP.name}>
            {(id) => (
              <Input
                id={id}
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <PermissionPicker
            options={catalogue.data ?? []}
            value={permissions}
            onChange={setPermissions}
          />
          {create.error && (
            <ErrorBanner error={create.error} title={t("Not saved")} />
          )}
          <DialogFooter>
            <Button type="submit" disabled={create.isPending || !name.trim()}>
              {t("Save")}
            </Button>
          </DialogFooter>
        </form>
      </FieldHelpProvider>
    </DialogContent>
  );
}

export function RolesScreen() {
  const navigate = useNavigate();
  const roles = useRoles();
  const users = useUsers();
  const [creating, setCreating] = useState(false);

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("Roles")}
        description={t("Named sets of permissions to give to users and keys.")}
        actions={
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus aria-hidden />
            {t("Add role")}
          </Button>
        }
      />
      {roles.error && (
        <ErrorBanner error={roles.error} onRetry={() => void roles.refetch()} />
      )}
      {roles.isPending && !roles.error && <PageSkeleton rows={1} />}
      {roles.data && (
        <Card className="py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Name")}</TableHead>
                <TableHead>{t("Permissions")}</TableHead>
                <TableHead>{t("Users")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {roles.data.map((role) => (
                <TableRow
                  key={role.id}
                  className="cursor-pointer"
                  onClick={() =>
                    void navigate({
                      to: "/settings/roles/$roleId",
                      params: { roleId: String(role.id) },
                    })
                  }
                >
                  <TableCell>
                    <Link
                      to="/settings/roles/$roleId"
                      params={{ roleId: String(role.id) }}
                      className="font-medium underline-offset-4 hover:underline"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {role.name}
                    </Link>
                  </TableCell>
                  <TableCell>{role.permissions.length}</TableCell>
                  <TableCell>
                    {users.data?.filter((u) => u.roles.includes(role.name))
                      .length ?? "-"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
      <Dialog open={creating} onOpenChange={setCreating}>
        {creating && <CreateRoleDialog onClose={() => setCreating(false)} />}
      </Dialog>
    </div>
  );
}

export function RoleScreen() {
  const { roleId } = useParams({ from: "/app/settings/roles/$roleId" });
  return <RoleDetail key={roleId} id={Number(roleId)} />;
}

function RoleDetail({ id }: { id: number }) {
  const navigate = useNavigate();
  const roles = useRoles();
  const users = useUsers();
  const catalogue = usePermissionCatalogue();
  const update = useUpdateRole();
  const remove = useDeleteRole();
  const [deleting, setDeleting] = useState(false);

  const role = roles.data?.find((r) => r.id === id);
  const server = useMemo(() => role?.permissions ?? null, [role]);
  const { draft, dirty, edit, discard, saved } = useSectionDraft(
    server,
    (names) => JSON.stringify([...names].sort()),
    update,
  );
  const fixed = role?.name === ADMIN_ROLE;
  // The list reloads without the role just before the page is left.
  const leaving = remove.isPending || remove.isSuccess;

  const save = () => {
    if (!role || !draft) return;
    update.mutate(
      { id, body: { name: role.name, permissions: draft } },
      {
        onSuccess: () => {
          saved(draft);
          notifySaved(role.name);
        },
      },
    );
  };

  return (
    <>
      <UnsavedGuard dirty={dirty} />
      <BackLink to="/settings/roles" label={t("Roles")} />
      {roles.error && (
        <ErrorBanner error={roles.error} onRetry={() => void roles.refetch()} />
      )}
      {!role && !roles.error && (roles.isPending || leaving) && (
        <PageSkeleton rows={2} />
      )}
      {roles.data && !role && !leaving && (
        <ListEmpty icon={ShieldCheck} title={t("This role does not exist")} />
      )}
      {role && draft && (
        <>
          <PageHeader
            title={role.name}
            description={
              fixed
                ? t("Built in: it holds every permission and cannot change.")
                : t("Users with this role get these permissions.")
            }
            actions={
              !fixed && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={dirty || update.isPending}
                  onClick={() => {
                    remove.reset();
                    setDeleting(true);
                  }}
                >
                  {t("Delete role")}
                </Button>
              )
            }
          />
          {update.error && (
            <ErrorBanner error={update.error} title={t("Not saved")} />
          )}
          {fixed ? (
            <SectionCard title={t("Permissions")}>
              <PermissionList names={role.permissions} />
            </SectionCard>
          ) : (
            <Card className="px-6">
              {catalogue.error && (
                <ErrorBanner
                  error={catalogue.error}
                  onRetry={() => void catalogue.refetch()}
                />
              )}
              <PermissionPicker
                options={catalogue.data ?? []}
                value={draft}
                onChange={edit}
                describe={describePermission}
              />
            </Card>
          )}
          <SectionCard title={t("Users with this role")}>
            {users.error && (
              <ErrorBanner
                error={users.error}
                onRetry={() => void users.refetch()}
              />
            )}
            {users.data && (
              <UserList
                users={users.data.filter((u) => u.roles.includes(role.name))}
              />
            )}
          </SectionCard>
          <SaveBar
            dirty={dirty}
            pending={update.isPending}
            onSave={save}
            onDiscard={discard}
          />
        </>
      )}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t("Delete role {name}?", { name: role?.name ?? "" })}
        description={t("Users and keys with this role lose its permissions.")}
        confirmLabel={t("Delete")}
        destructive
        pending={remove.isPending}
        error={remove.error}
        errorTitle={t("Not deleted")}
        onConfirm={() =>
          remove.mutate(id, {
            onSuccess: () =>
              void navigate({ to: "/settings/roles", replace: true }),
          })
        }
      />
    </>
  );
}
