import { Check, ChevronsUpDown } from "lucide-react";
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
import { useCredentialLabel } from "./useCredentialLabel";

type CredentialPickerProps = {
  label: string;
  id?: string;
  describedBy?: string;
  value: string;
  /** Names of the credentials that exist. */
  credentials: readonly string[];
  onChange: (value: string) => void;
};

/**
 * Searchable credential picker. Lists only existing credentials; a stale value
 * stays visible (marked) so it isn't silently changed.
 */
export function CredentialPicker({
  label,
  id,
  describedBy,
  value,
  credentials,
  onChange,
}: CredentialPickerProps) {
  const [open, setOpen] = useState(false);
  const labelOf = useCredentialLabel();
  const stale = value !== "" && !credentials.includes(value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          id={id}
          aria-label={label}
          aria-describedby={describedBy}
          aria-required
          className="w-full justify-between font-normal"
        >
          <span className={value === "" ? "text-muted-foreground" : ""}>
            {value === ""
              ? t("Select credential…")
              : stale
                ? t("{value} (unavailable)", { value })
                : labelOf(value)}
          </span>
          <ChevronsUpDown className="opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) p-0">
        <Command>
          <CommandInput placeholder={t("Search credentials…")} />
          <CommandList>
            <CommandEmpty>{t("No credential found.")}</CommandEmpty>
            {credentials.map((name) => (
              <CommandItem
                key={name}
                value={name}
                keywords={[labelOf(name)]}
                onSelect={() => {
                  onChange(name);
                  setOpen(false);
                }}
              >
                {labelOf(name)}
                {labelOf(name) !== name && (
                  <span className="font-mono text-muted-foreground text-xs">
                    {name}
                  </span>
                )}
                <Check
                  aria-hidden
                  className={name === value ? "ml-auto" : "ml-auto opacity-0"}
                />
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
