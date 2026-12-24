import { Link, Navigate, useRouterState } from "@tanstack/react-router";
import { Compass, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { ListEmpty } from "./ListEmpty";
import { movedTo } from "./nav";

const Home = () => (
  <Button asChild size="sm" variant="outline">
    <Link to="/">{t("Go to your overview")}</Link>
  </Button>
);

/** Sends an address from before the two areas on; otherwise says it is none. */
export function NotFound() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const to = movedTo(pathname);
  if (to) return <Navigate to={to} replace />;
  return (
    <ListEmpty
      icon={Compass}
      title={t("There is no such page")}
      action={<Home />}
    />
  );
}

export function NoAccess() {
  return (
    <ListEmpty
      icon={Lock}
      title={t("You may not open this page")}
      description={t("Ask someone who manages users for the permission.")}
      action={<Home />}
    />
  );
}
