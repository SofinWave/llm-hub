import { CircleQuestionMark } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { t } from "@/i18n";

/**
 * Help on the right side; the page or form next to it stays usable, and a
 * click there closes the help.
 */
export function HelpPanel({
  title,
  open,
  onClose,
  children,
}: {
  title?: string;
  open: boolean;
  onClose: () => void;
  /** Holds a `SheetDescription`. */
  children: ReactNode;
}) {
  // A click beside a form's dialog would close the form too, and lose what was
  // typed. While help is open, it closes only the help.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        e.target instanceof Element &&
        e.target.closest("[data-slot=dialog-overlay]")
      ) {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () =>
      document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open, onClose]);
  return (
    <Sheet
      modal={false}
      open={open}
      onOpenChange={(next) => !next && onClose()}
    >
      {open && (
        <SheetContent
          className="gap-0"
          onFocusOutside={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => {
            // Another "?" changes what the open panel shows.
            if (e.target instanceof Element && e.target.closest("[data-help]"))
              e.preventDefault();
          }}
          // The dialog's scroll lock would otherwise block scrolling here.
          onWheel={(e) => e.stopPropagation()}
          onTouchMove={(e) => e.stopPropagation()}
        >
          <SheetHeader className="border-b pr-12">
            <SheetTitle>{title}</SheetTitle>
          </SheetHeader>
          <div
            key={title}
            className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto p-4"
          >
            {children}
          </div>
        </SheetContent>
      )}
    </Sheet>
  );
}

/** The "?" after a label. */
export function HelpIconButton({
  label,
  onClick,
}: {
  /** The label it explains. */
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-help
      aria-label={t("Help: {label}", { label })}
      className="-my-1 rounded-full p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      onClick={onClick}
    >
      <CircleQuestionMark className="size-3.5" aria-hidden />
    </button>
  );
}
