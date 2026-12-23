import { useBlocker } from "@tanstack/react-router";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { t } from "@/i18n";

/** Asks before in-app navigation or a tab close discards unsaved edits. */
export function UnsavedGuard({ dirty }: { dirty: boolean }) {
  const blocker = useBlocker({
    shouldBlockFn: () => true,
    disabled: !dirty,
    enableBeforeUnload: () => dirty,
    withResolver: true,
  });
  return (
    <ConfirmDialog
      open={blocker.status === "blocked"}
      onOpenChange={(open) => {
        if (!open) blocker.reset?.();
      }}
      title={t("Discard unsaved changes?")}
      description={t(
        "You have changes that are not saved. Leaving this page will lose them.",
      )}
      confirmLabel={t("Discard changes")}
      destructive
      onConfirm={() => blocker.proceed?.()}
    />
  );
}
