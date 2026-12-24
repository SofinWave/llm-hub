import { createContext, type ReactNode, useContext, useState } from "react";
import { HelpIconButton, HelpPanel } from "@/components/common/HelpPanel";
import { ProviderLogo } from "@/components/ProviderLogo";
import { Badge } from "@/components/ui/badge";
import { SheetDescription } from "@/components/ui/sheet";
import { t } from "@/i18n";
import type { FieldHelp, HelpTopic } from "./fieldHelp";

/** A topic the form resolves, or the help itself. */
export type HelpRef = HelpTopic | FieldHelp;

const OpenHelpContext = createContext<((help: HelpRef) => void) | null>(null);

type FieldHelpProviderProps = {
  /** Resolves topics on every render, so the open panel follows the form. */
  helpFor?: (topic: HelpTopic) => FieldHelp;
  children: ReactNode;
};

/** Lets the `HelpButton`s inside open one shared panel on the right. */
export function FieldHelpProvider({
  helpFor,
  children,
}: FieldHelpProviderProps) {
  const [topic, setTopic] = useState<HelpRef | null>(null);
  const help = typeof topic === "string" ? (helpFor?.(topic) ?? null) : topic;
  return (
    <OpenHelpContext value={setTopic}>
      {children}
      <HelpPanel
        title={help?.title}
        open={help !== null}
        onClose={() => setTopic(null)}
      >
        {help && (
          <>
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
                <h3 className="font-medium">
                  {help.optionsTitle ?? t("Options")}
                </h3>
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
          </>
        )}
      </HelpPanel>
    </OpenHelpContext>
  );
}

/** Opens the shared panel; null outside a `FieldHelpProvider`. */
export const useOpenHelp = () => useContext(OpenHelpContext);

/** The "?" after a field's label. */
export function HelpButton({
  topic,
  label,
}: {
  topic: HelpRef;
  label: string;
}) {
  const openHelp = useOpenHelp();
  if (!openHelp) return null;
  return <HelpIconButton label={label} onClick={() => openHelp(topic)} />;
}
