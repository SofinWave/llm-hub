import { useNewKeySecrets } from "@/api/queries";
import { CopyButton } from "@/components/CopyButton";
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

/** Shows each new key's one-time secret, whatever page the user is on by then. */
export function NewKeyDialog() {
  const { secret, dismiss } = useNewKeySecrets();
  return (
    <Dialog open={secret !== null} onOpenChange={(open) => !open && dismiss()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Key created")}</DialogTitle>
          <DialogDescription>
            {t("This key is shown only once.")}
          </DialogDescription>
        </DialogHeader>
        {secret && (
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md bg-muted px-2 py-1.5 font-mono text-xs">
              {secret}
            </code>
            <CopyButton key={secret} value={secret} label={t("Copy key")} />
          </div>
        )}
        <DialogFooter>
          <Button onClick={dismiss}>{t("Done")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
