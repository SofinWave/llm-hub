import { Trash2 } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorBanner } from "@/components/ErrorBanner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { t } from "@/i18n";
import { FieldHelpProvider } from "./accounts/FieldHelpPanel";

type EntryDialogProps = {
  title: string;
  description: string;
  pending: boolean;
  saveDisabled?: boolean;
  error: unknown;
  onClose: () => void;
  onSubmit: () => void;
  /** Absent for a new entry. */
  remove?: { title: string; description: string; onConfirm: () => void };
  children: ReactNode;
};

/** The dialog that adds or edits one entry; its fields can have a "?". */
export function EntryDialog({
  title,
  description,
  pending,
  saveDisabled,
  error,
  onClose,
  onSubmit,
  remove,
  children,
}: EntryDialogProps) {
  const [removing, setRemoving] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
        // A stray click beside the form must not throw the input away.
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="break-all">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <FieldHelpProvider>
          <form className="grid gap-5" onSubmit={submit} noValidate>
            {children}
            {error != null && !removing && (
              <ErrorBanner error={error} title={t("Not saved")} />
            )}
            <DialogFooter>
              {remove && (
                <Button
                  type="button"
                  variant="destructive"
                  className="sm:mr-auto"
                  disabled={pending}
                  onClick={() => setRemoving(true)}
                >
                  <Trash2 aria-hidden />
                  {t("Delete")}
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={onClose}
              >
                {t("Cancel")}
              </Button>
              <Button type="submit" disabled={pending || saveDisabled}>
                {t("Save")}
              </Button>
            </DialogFooter>
          </form>
        </FieldHelpProvider>
        {remove && (
          <ConfirmDialog
            open={removing}
            onOpenChange={setRemoving}
            title={remove.title}
            description={remove.description}
            confirmLabel={t("Delete")}
            destructive
            pending={pending}
            error={error}
            onConfirm={remove.onConfirm}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
