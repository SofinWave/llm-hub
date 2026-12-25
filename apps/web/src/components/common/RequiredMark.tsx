/**
 * The "*" after the label of a field that must be filled in. Goes next to the
 * `<Label>`, not in it: the input's `required` already tells screen readers.
 */
export function RequiredMark() {
  return (
    <span aria-hidden className="text-destructive text-sm leading-none">
      *
    </span>
  );
}
