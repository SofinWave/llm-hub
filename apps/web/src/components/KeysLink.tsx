import { Link } from "@tanstack/react-router";
import { KeySquare } from "lucide-react";
import { useCan } from "@/auth/session";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";

/** Leads to the one page where keys are made, for users who may open it. */
export function KeysLink() {
  if (!useCan("keys.manage")) return null;
  return (
    <Button size="sm" variant="outline" asChild>
      <Link to="/settings/keys">
        <KeySquare aria-hidden />
        {t("Manage keys")}
      </Link>
    </Button>
  );
}
