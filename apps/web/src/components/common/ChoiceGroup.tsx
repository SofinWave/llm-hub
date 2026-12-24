import type { ReactNode } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

export type Choice<T extends string> = {
  value: T;
  label: string;
  icon?: ReactNode;
  lang?: string;
};

/** A ToggleGroup where one option is always chosen. */
export function ChoiceGroup<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Choice<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      className="flex-wrap"
      aria-label={label}
      value={value}
      onValueChange={(next) => {
        // Empty when the chosen option is pressed again.
        if (next) onChange(next as T);
      }}
    >
      {options.map((o) => (
        <ToggleGroupItem key={o.value} value={o.value} lang={o.lang}>
          {o.icon}
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
