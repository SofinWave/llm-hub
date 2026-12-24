import { CheckList } from "@/components/PermissionPicker";
import { t } from "@/i18n";
import { useOpenHelp } from "./accounts/FieldHelpPanel";
import { ROLES_HELP } from "./formHelp";

export function RolesField(props: {
  options: readonly string[];
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const openHelp = useOpenHelp();
  return (
    <CheckList
      {...props}
      legend={t("Roles")}
      onHelp={openHelp ? () => openHelp(ROLES_HELP) : undefined}
    />
  );
}
