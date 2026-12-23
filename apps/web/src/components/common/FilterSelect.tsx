import { ChevronsUpDown } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { t } from "@/i18n";

/** A searchable one-value filter; `undefined` means no filter. */
export function FilterSelect({
  label,
  allLabel,
  value,
  options,
  format = (v) => v,
  shorten = format,
  onChange,
}: {
  label: string;
  /** Shown while nothing is filtered, e.g. "All machines". */
  allLabel: string;
  value: string | undefined;
  options: readonly string[];
  format?: (value: string) => string;
  /** What the closed control shows, when `format` is too long for it. */
  shorten?: (value: string) => string;
  onChange: (value: string | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  // A chosen value the current range lacks stays listed, so it can be seen.
  const listed =
    value === undefined || options.includes(value)
      ? options
      : [value, ...options];
  const pick = (next: string | undefined) => {
    onChange(next);
    setOpen(false);
  };
  const item = (key: string, text: string, v: string | undefined) => (
    <CommandItem
      key={key}
      value={key}
      data-checked={v === value}
      onSelect={() => pick(v)}
    >
      <span className="break-all">{text}</span>
    </CommandItem>
  );
  const text = value === undefined ? allLabel : format(value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={`${label}: ${text}`}
          className="w-full justify-between font-normal sm:w-52"
        >
          <span className="truncate" title={text}>
            {value === undefined ? allLabel : shorten(value)}
          </span>
          <ChevronsUpDown className="opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0">
        <Command>
          <CommandInput placeholder={t("Search…")} />
          <CommandList>
            <CommandEmpty>{t("No match.")}</CommandEmpty>
            {item(allLabel, allLabel, undefined)}
            {listed.map((v) => item(`${format(v)} `, format(v), v))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
