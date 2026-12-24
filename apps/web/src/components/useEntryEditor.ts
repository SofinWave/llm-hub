import { useState } from "react";
import { notifySaved } from "@/components/notify";
import { t } from "@/i18n";
import { withEntry } from "@/lib/entries";

type Mutation<Section> = {
  isPending: boolean;
  error: unknown;
  reset: () => void;
  mutate: (body: Section, options: { onSuccess: () => void }) => void;
};

/**
 * Adds, edits or deletes one entry of a config list in a dialog. The API takes
 * the whole list, so each save sends it with that one entry changed.
 */
export function useEntryEditor<T, Section>({
  entries,
  update,
  toSection,
  savedLabel,
}: {
  entries: readonly T[];
  update: Mutation<Section>;
  toSection: (entries: T[]) => Section;
  /** Names the list in the "… saved" message. */
  savedLabel: string;
}) {
  /** `original` is null for a new entry, which may start from `initial`. */
  const [editing, setEditing] = useState<{
    original: T | null;
    initial: T | null;
  } | null>(null);
  const [conflict, setConflict] = useState<Error | null>(null);

  const start = (original: T | null, initial: T | null) => {
    update.reset();
    setConflict(null);
    setEditing({ original, initial });
  };
  return {
    editing,
    pending: update.isPending,
    error: conflict ?? update.error,
    add: (initial: T | null = null) => start(null, initial),
    open: (entry: T) => start(entry, entry),
    /** Stays open while a save is running, so its outcome is seen. */
    close: () => {
      if (!update.isPending) setEditing(null);
    },
    /** Saves the open entry as `next`, or deletes it when null. */
    commit: (next: T | null) => {
      if (!editing) return;
      const list = withEntry(entries, editing.original, next);
      if (!list) {
        setConflict(
          new Error(
            t(
              "This entry was changed elsewhere. Close this window and open it again.",
            ),
          ),
        );
        return;
      }
      update.mutate(toSection(list), {
        onSuccess: () => {
          setEditing(null);
          notifySaved(savedLabel);
        },
      });
    },
  };
}
