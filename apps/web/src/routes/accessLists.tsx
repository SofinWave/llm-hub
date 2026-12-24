import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { components } from "@/api/schema";
import { Badge } from "@/components/ui/badge";
import { t } from "@/i18n";
import { describePermission } from "@/lib/permissions";

type User = components["schemas"]["UserPayload"];

const None = () => <p className="text-muted-foreground text-sm">{t("None")}</p>;

export function PermissionLink({ name }: { name: string }) {
  return (
    <Link
      to="/settings/permissions/detail"
      search={{ name }}
      className="font-mono text-xs underline-offset-4 hover:underline"
    >
      {name}
    </Link>
  );
}

/** Permissions with what each allows. */
export function PermissionList({ names }: { names: string[] }) {
  if (names.length === 0) return <None />;
  return (
    <ul className="divide-y">
      {names.map((name) => (
        <li key={name} className="py-2 first:pt-0 last:pb-0">
          <PermissionLink name={name} />
          <p className="text-muted-foreground text-sm">
            {describePermission(name)}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** Users by name, with an optional note about each. */
export function UserList({
  users,
  note,
}: {
  users: User[];
  note?: (user: User) => ReactNode;
}) {
  if (users.length === 0) return <None />;
  return (
    <ul className="divide-y">
      {users.map((u) => (
        <li
          key={u.id}
          className="flex flex-wrap items-center gap-2 py-2 text-sm first:pt-0 last:pb-0"
        >
          <span className="font-medium">{u.username}</span>
          {!u.is_active && <Badge variant="outline">{t("Inactive")}</Badge>}
          {note && <span className="text-muted-foreground">{note(u)}</span>}
        </li>
      ))}
    </ul>
  );
}
