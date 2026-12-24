import { useNavigate, useSearch } from "@tanstack/react-router";
import { useUsers } from "@/api/queries";
import { useCan } from "@/auth/session";
import { OptionSelect } from "@/components/OptionSelect";
import { t } from "@/i18n";

/** The `?user=` an admin page is narrowed to. */
export function useUserFilter(): number | undefined {
  return (useSearch({ strict: false }) as { user?: number }).user;
}

/** Narrows an admin page to one user; only for those who may list users. */
export function UserFilter({ onChange }: { onChange?: () => void }) {
  const value = useUserFilter();
  const navigate = useNavigate();
  const canList = useCan("users.manage");
  const { data: users } = useUsers(canList);
  if (!canList) return null;
  return (
    <OptionSelect
      label={t("User")}
      className="w-44"
      size="sm"
      value={value === undefined ? "" : String(value)}
      options={[
        { value: "", label: t("Everyone") },
        ...(users ?? []).map((u) => ({
          value: String(u.id),
          label: u.username,
        })),
      ]}
      onChange={(v) => {
        onChange?.();
        void navigate({
          to: ".",
          search: { user: v === "" ? undefined : Number(v) },
          replace: true,
        });
      }}
    />
  );
}
