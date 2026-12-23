import { CircleQuestionMark } from "lucide-react";
import { createContext, type ReactNode, useContext, useState } from "react";
import { ProviderLogo } from "@/components/ProviderLogo";
import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { t } from "@/i18n";
import type { FieldHelp, HelpTopic } from "./fieldHelp";

const OpenHelpContext = createContext<((topic: HelpTopic) => void) | null>(
  null,
);

type FieldHelpProviderProps = {
  /** Resolved on every render, so the open panel follows the form. */
  helpFor: (topic: HelpTopic) => FieldHelp;
  children: ReactNode;
};

/** Lets the `HelpButton`s inside open one shared panel on the right. */
export function FieldHelpProvider({
  helpFor,
  children,
}: FieldHelpProviderProps) {
  const [topic, setTopic] = useState<HelpTopic | null>(null);
  const help = topic && helpFor(topic);
  return (
    <OpenHelpContext value={setTopic}>
      {children}
      {/* Not modal: the form stays visible and usable next to the panel. */}
      <Sheet
        modal={false}
        open={help !== null}
        onOpenChange={(open) => !open && setTopic(null)}
      >
        {help && (
          <SheetContent
            className="gap-0"
            onInteractOutside={(e) => e.preventDefault()}
            // The dialog's scroll lock would otherwise block scrolling here.
            onWheel={(e) => e.stopPropagation()}
            onTouchMove={(e) => e.stopPropagation()}
          >
            <SheetHeader className="border-b pr-12">
              <SheetTitle>{help.title}</SheetTitle>
            </SheetHeader>
            <div
              key={topic}
              className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto p-4"
            >
              <SheetDescription asChild>
                <div className="grid gap-2">
                  {help.description.map((text) => (
                    <p key={text} className="break-words">
                      {text}
                    </p>
                  ))}
                </div>
              </SheetDescription>
              {help.options && (
                <section className="grid gap-2">
                  <h3 className="font-medium">{t("Options")}</h3>
                  <ul className="grid gap-2">
                    {help.options.map((o) => {
                      const selected = o.value === help.selected;
                      return (
                        <li
                          key={o.value}
                          className="grid gap-1 rounded-md border p-3"
                        >
                          <span className="flex items-center gap-2 font-medium">
                            {topic === "kind" && (
                              <ProviderLogo kind={o.value} label={o.label} />
                            )}
                            {o.label}
                            {selected && (
                              <Badge variant="secondary" className="ml-auto">
                                {t("Selected")}
                              </Badge>
                            )}
                          </span>
                          <span className="whitespace-pre-line break-words text-muted-foreground text-xs">
                            {o.description}
                          </span>
                          {o.details && (
                            <dl className="mt-1 grid gap-2 text-xs">
                              {o.details.map((d) => (
                                <div key={d.label}>
                                  <dt className="font-medium">{d.label}</dt>
                                  <dd className="break-words text-muted-foreground">
                                    {d.text}
                                  </dd>
                                </div>
                              ))}
                            </dl>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </div>
          </SheetContent>
        )}
      </Sheet>
    </OpenHelpContext>
  );
}

/** The "?" after a field's label. */
export function HelpButton({
  topic,
  label,
}: {
  topic: HelpTopic;
  label: string;
}) {
  const openHelp = useContext(OpenHelpContext);
  if (!openHelp) return null;
  return (
    <button
      type="button"
      aria-label={t("Help: {label}", { label })}
      className="-my-1 rounded-full p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => openHelp(topic)}
    >
      <CircleQuestionMark className="size-3.5" aria-hidden />
    </button>
  );
}
