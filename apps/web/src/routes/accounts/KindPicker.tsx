import { ChevronsUpDown } from "lucide-react";
import { useState } from "react";
import type { Option } from "@/components/OptionSelect";
import { ProviderLogo } from "@/components/ProviderLogo";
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

type KindPickerProps = {
  id: string;
  value: string;
  options: readonly Option[];
  onChange: (value: string) => void;
};

/** Searchable provider list; matches the label or the kind itself. */
export function KindPicker({ id, value, options, onChange }: KindPickerProps) {
  const [open, setOpen] = useState(false);
  const label = options.find((o) => o.value === value)?.label ?? value;
  return (
    // `modal` lets the list scroll while a dialog is open around it.
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="outline"
          role="combobox"
          aria-required
          aria-expanded={open}
          className="w-full justify-between font-normal"
        >
          <span className="flex min-w-0 items-center gap-2">
            <ProviderLogo kind={value} label={label} />
            <span className="truncate">{label}</span>
          </span>
          <ChevronsUpDown className="opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) p-0">
        <Command>
          <CommandInput placeholder={t("Search providers…")} />
          <CommandList>
            <CommandEmpty>{t("No provider found.")}</CommandEmpty>
            {options.map((o) => (
              <CommandItem
                key={o.value}
                value={o.value}
                keywords={[o.label]}
                data-checked={o.value === value}
                onSelect={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
              >
                <ProviderLogo kind={o.value} label={o.label} />
                {o.label}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
