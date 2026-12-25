import { type ReactNode, useId } from "react";
import { RequiredMark } from "@/components/common/RequiredMark";
import { OptionSelect } from "@/components/OptionSelect";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type {
  AccountFormErrors,
  AccountFormValues,
  CredentialKindInfo,
} from "./accountModel";
import { HelpButton, type HelpRef } from "./FieldHelpPanel";

/** Props every form section receives. */
export type SectionProps = {
  values: AccountFormValues;
  kind: CredentialKindInfo;
  errors: AccountFormErrors;
  onChange: (patch: Partial<AccountFormValues>) => void;
};

type FieldProps = {
  label: string;
  /** Shows a "?" after the label that explains the field. */
  help?: HelpRef;
  /** Marks the label with "*"; set `required` or `aria-required` on the input too. */
  required?: boolean;
  hint?: ReactNode;
  error?: string;
  children: (id: string, describedBy: string | undefined) => ReactNode;
};

/** Label + control + hint/error, wired up for accessibility. */
export function Field({
  label,
  help,
  required,
  hint,
  error,
  children,
}: FieldProps) {
  const id = useId();
  const noteId = `${id}-note`;
  const note = error ?? hint;
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center gap-1">
        <Label htmlFor={id}>{label}</Label>
        {required && <RequiredMark />}
        {help && <HelpButton topic={help} label={label} />}
      </div>
      {children(id, note ? noteId : undefined)}
      {note && (
        <p
          id={noteId}
          className={
            error ? "text-destructive text-xs" : "text-muted-foreground text-xs"
          }
        >
          {note}
        </p>
      )}
    </div>
  );
}

type SelectFieldProps = {
  label: string;
  help?: HelpRef;
  /** For a choice the user has to make, not a setting that has a default. */
  required?: boolean;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  hint?: ReactNode;
};

export function SelectField({
  label,
  help,
  required,
  value,
  options,
  onChange,
  hint,
}: SelectFieldProps) {
  return (
    <Field label={label} help={help} required={required} hint={hint}>
      {(id, describedBy) => (
        <OptionSelect
          id={id}
          describedBy={describedBy}
          required={required}
          value={value}
          options={options}
          onChange={onChange}
        />
      )}
    </Field>
  );
}

export function CheckboxField({
  label,
  help,
  checked,
  onChange,
}: {
  label: string;
  help?: HelpRef;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(c) => onChange(c === true)}
      />
      <div className="flex items-center gap-1">
        <Label htmlFor={id}>{label}</Label>
        {help && <HelpButton topic={help} label={label} />}
      </div>
    </div>
  );
}

/** Label + Switch for an on/off setting, with an optional hint. */
export function SwitchField({
  label,
  help,
  hint,
  checked,
  onChange,
}: {
  label: string;
  help?: HelpRef;
  hint?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="grid gap-1">
        <div className="flex items-center gap-1">
          <Label htmlFor={id}>{label}</Label>
          {help && <HelpButton topic={help} label={label} />}
        </div>
        {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

/** `[{value, label}]` where label = value, for plain string option lists. */
export const plainOptions = (values: readonly string[]) =>
  values.map((value) => ({ value, label: value }));
