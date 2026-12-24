import { Link, useSearch } from "@tanstack/react-router";
import { usePermissionCatalogue, useRoles, useUsers } from "@/api/queries";
import type { components } from "@/api/schema";
import { BackLink } from "@/components/BackLink";
import { ErrorBanner } from "@/components/ErrorBanner";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { t } from "@/i18n";
import { describePermission } from "@/lib/permissions";
import { PermissionLink, UserList } from "./accessLists";

type Schemas = components["schemas"];
type User = Schemas["UserPayload"];
type Role = Schemas["RolePayload"];

/** The names of the user's roles that hold the permission. */
const viaRoles = (user: User, holders: Role[]) =>
  holders.filter((r) => user.roles.includes(r.name)).map((r) => r.name);

function holdersOf(name: string, roles: Role[], users: User[]) {
  const inRoles = roles.filter((r) => r.permissions.includes(name));
  return {
    roles: inRoles,
    users: users.filter(
      (u) => u.permissions.includes(name) || viaRoles(u, inRoles).length > 0,
    ),
  };
}

function useAccess() {
  const catalogue = usePermissionCatalogue();
  const roles = useRoles();
  const users = useUsers();
  const queries = [catalogue, roles, users];
  const failed = queries.filter((q) => q.error);
  return {
    data:
      catalogue.data && roles.data && users.data
        ? { names: catalogue.data, roles: roles.data, users: users.data }
        : undefined,
    error: failed[0]?.error,
    retry: () => {
      for (const q of failed) void q.refetch();
    },
  };
}

export function PermissionsScreen() {
  const { data, error, retry } = useAccess();
  // Model globs are made up as they are granted, so the catalogue lacks them.
  const names = data && [
    ...new Set([
      ...data.names,
      ...[...data.roles, ...data.users].flatMap((x) => x.permissions).sort(),
    ]),
  ];
  return (
    <div className="space-y-4">
      <PageHeader
        title={t("Permissions")}
        description={t(
          "What the hub can allow. The list is fixed; give permissions through a role or to a user directly.",
        )}
      />
      {error && <ErrorBanner error={error} onRetry={retry} />}
      {!data && !error && <PageSkeleton rows={2} />}
      {data && names && (
        <Card className="py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Name")}</TableHead>
                <TableHead>{t("Allows")}</TableHead>
                <TableHead>{t("Roles")}</TableHead>
                <TableHead>{t("Users")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {names.map((name) => {
                const holders = holdersOf(name, data.roles, data.users);
                return (
                  <TableRow key={name}>
                    <TableCell>
                      <PermissionLink name={name} />
                    </TableCell>
                    <TableCell className="min-w-56 whitespace-normal text-muted-foreground">
                      {describePermission(name)}
                    </TableCell>
                    <TableCell>{holders.roles.length}</TableCell>
                    <TableCell>{holders.users.length}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}

export function PermissionScreen() {
  const { name } = useSearch({ from: "/app/settings/permissions/detail" });
  const { data, error, retry } = useAccess();
  const holders = data && holdersOf(name, data.roles, data.users);
  return (
    <>
      <BackLink to="/settings/permissions" label={t("Permissions")} />
      <PageHeader title={name} description={describePermission(name)} />
      {error && <ErrorBanner error={error} onRetry={retry} />}
      {!data && !error && <PageSkeleton rows={2} />}
      {holders && (
        <>
          <SectionCard title={t("Roles with this permission")}>
            {holders.roles.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("None")}</p>
            ) : (
              <ul className="divide-y">
                {holders.roles.map((role) => (
                  <li key={role.id} className="py-2 first:pt-0 last:pb-0">
                    <Link
                      to="/settings/roles/$roleId"
                      params={{ roleId: String(role.id) }}
                      className="font-medium text-sm underline-offset-4 hover:underline"
                    >
                      {role.name}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
          <SectionCard title={t("Users with this permission")}>
            <UserList
              users={holders.users}
              note={(user) =>
                [
                  ...(user.permissions.includes(name)
                    ? [t("given directly")]
                    : []),
                  ...viaRoles(user, holders.roles).map((role) =>
                    t("through role {role}", { role }),
                  ),
                ].join(", ")
              }
            />
          </SectionCard>
        </>
      )}
    </>
  );
}
