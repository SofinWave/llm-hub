import { CopyButton } from "@/components/CopyButton";
import { t } from "@/i18n";

/** Text to paste elsewhere, with a button that copies it. */
export function CopyBlock({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start gap-2">
      <figure aria-label={label} className="m-0 min-w-0 flex-1">
        <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">
          {value}
        </pre>
      </figure>
      <CopyButton value={value} label={t("Copy {label}", { label })} />
    </div>
  );
}
