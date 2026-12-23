import { toast } from "sonner";
import { errorText } from "@/api/errors";
import { t } from "@/i18n";

/** Toast for a finished section save. Errors also stay in the page banner. */
export const notifySaved = (what: string) =>
  toast.success(t("{what} saved", { what }));
export const notifySaveFailed = (what: string, error: unknown) =>
  toast.error(t("{what} not saved", { what }), {
    description: errorText(error),
  });
export const notifyKeyNotCreated = (name: string, error: unknown) =>
  toast.error(t("Key {name} not created", { name }), {
    description: errorText(error),
  });
export const notifySignOutFailed = (error: unknown) =>
  toast.error(t("Not signed out"), { description: errorText(error) });
