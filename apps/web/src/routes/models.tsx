import {
  ArrowDown,
  ArrowUp,
  Boxes,
  LayoutTemplate,
  Plus,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useConfig, useCredentialKinds, useUpdateModels } from "@/api/queries";
import { CredentialPicker } from "@/components/CredentialPicker";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ListEmpty } from "@/components/ListEmpty";
import { OptionSelect } from "@/components/OptionSelect";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useEntryEditor } from "@/components/useEntryEditor";
import { t } from "@/i18n";
import { CheckboxField, Field, SelectField } from "./accounts/fields";
import { EntryDialog } from "./EntryDialog";
import { MODEL_HELP } from "./formHelp";
import {
  FORMATS,
  hasErrors,
  levelsFor,
  type ModelContext,
  type ModelDraft,
  type ModelEntry,
  modelFromSuggestion,
  moveItem,
  newModel,
  newTarget,
  STRATEGIES,
  type Strategy,
  selectableCredentials,
  type TargetDraft,
  type TargetErrors,
  toModelDraft,
  toModelEntry,
  UNSET_LEVEL,
  validateModel,
  withCredential,
} from "./modelsModel";

export function ModelsScreen() {
  const config = useConfig();
  const kindsQuery = useCredentialKinds();
  const [templateOpen, setTemplateOpen] = useState(false);
  const models = useMemo(
    () => (config.data?.models ?? []).map((m) => toModelEntry(toModelDraft(m))),
    [config.data],
  );
  const editor = useEntryEditor({
    entries: models,
    update: useUpdateModels(),
    toSection: (list: ModelEntry[]) => ({ models: list }),
    savedLabel: t("Models"),
  });
  const context: ModelContext = {
    credentials: config.data?.credentials ?? [],
    kinds: kindsQuery.data?.kinds ?? [],
  };
  const loadError = config.error ?? kindsQuery.error;

  return (
    <>
      <PageHeader
        title={t("Models")}
        description={t(
          "The names clients can ask for, and which credentials serve them. Changes apply on save.",
        )}
        actions={
          config.data && (
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setTemplateOpen(true)}>
                <LayoutTemplate aria-hidden />
                {t("Add from template")}
              </Button>
              <Button onClick={() => editor.add()}>
                <Plus aria-hidden />
                {t("Add model")}
              </Button>
            </div>
          )
        }
      />

      {loadError && (
        <ErrorBanner
          error={loadError}
          onRetry={() => {
            void config.refetch();
            void kindsQuery.refetch();
          }}
        />
      )}
      {config.isPending && !loadError && <PageSkeleton />}

      {config.data && models.length === 0 && (
        <ListEmpty
          icon={Boxes}
          title={t("No models yet")}
          description={t(
            "Give clients a model name, like “smart” or “minimax-*”, and serve it from one or more credentials.",
          )}
        />
      )}
      {models.length > 0 && (
        <ModelsTable models={models} onOpen={editor.open} />
      )}

      <TemplateDialog
        open={templateOpen}
        onOpenChange={setTemplateOpen}
        context={context}
        taken={models.map((m) => m.name)}
        onPick={(model) => {
          setTemplateOpen(false);
          editor.add(model);
        }}
      />

      {editor.editing && (
        <ModelDialog
          original={editor.editing.original}
          initial={editor.editing.initial}
          taken={models
            .map((m) => m.name)
            .filter((name) => name !== editor.editing?.original?.name)}
          context={context}
          // Thinking levels are checked against the kinds, which must have loaded.
          ready={kindsQuery.data !== undefined}
          pending={editor.pending}
          error={editor.error}
          onClose={editor.close}
          onCommit={editor.commit}
        />
      )}
    </>
  );
}

type TemplateDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  context: ModelContext;
  /** Model names already in the list; their suggestions are not offered. */
  taken: string[];
  onPick: (model: ModelEntry) => void;
};

/** Offers each usable credential's kind `suggested_models` as ready-made entries. */
function TemplateDialog({
  open,
  onOpenChange,
  context,
  taken,
  onPick,
}: TemplateDialogProps) {
  const usable = new Set(selectableCredentials(context.credentials));
  const offers = context.credentials
    .filter((c) => usable.has(c.name))
    .flatMap((c) =>
      (context.kinds.find((k) => k.kind === c.kind)?.suggested_models ?? [])
        .filter((s) => !taken.includes(s.name))
        .map((suggestion) => ({ credential: c.name, suggestion })),
    );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("Add from template")}</DialogTitle>
          <DialogDescription>
            {t(
              "Suggested models for your credentials. Each passes the client's model name through to one credential, with the wire format that kind needs.",
            )}
          </DialogDescription>
        </DialogHeader>
        {offers.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t(
              "No suggestions for your credentials, or they are already added.",
            )}
          </p>
        ) : (
          <ul className="grid gap-2">
            {offers.map(({ credential, suggestion }) => (
              <li key={`${credential}/${suggestion.name}`}>
                <Button
                  variant="outline"
                  className="w-full justify-start font-normal"
                  onClick={() =>
                    onPick(modelFromSuggestion(suggestion, credential))
                  }
                >
                  <span className="font-mono">{suggestion.name}</span>
                  <span className="text-muted-foreground">
                    {t("via {credential}", { credential })} ·{" "}
                    {suggestion.format}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ModelsTable({
  models,
  onOpen,
}: {
  models: readonly ModelEntry[];
  onOpen: (model: ModelEntry) => void;
}) {
  return (
    <Card className="py-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("Model name")}</TableHead>
            <TableHead>{t("Strategy")}</TableHead>
            <TableHead>{t("Targets")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {models.map((model) => (
            <TableRow
              key={model.name}
              className="cursor-pointer"
              onClick={() => onOpen(model)}
            >
              <TableCell>
                {/* For the keyboard; its click reaches the row. */}
                <button
                  type="button"
                  className="rounded-sm font-medium font-mono outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {model.name}
                </button>
              </TableCell>
              <TableCell>
                {/* With one target there is nothing to choose. */}
                {model.targets.length > 1 ? (
                  STRATEGIES.find((s) => s.value === model.strategy)?.label
                ) : (
                  <span className="text-muted-foreground">-</span>
                )}
              </TableCell>
              <TableCell>
                <TargetNames targets={model.targets} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}

/** The first target, and how many follow, so that every row is one line. */
function TargetNames({ targets }: { targets: ModelEntry["targets"] }) {
  const name = (target: ModelEntry["targets"][number]) =>
    `${target.credential} → ${target.model === "*" ? t("same name") : target.model}`;
  const [first, ...others] = targets;
  return (
    <span className="flex items-center gap-2 whitespace-nowrap">
      {first && name(first)}
      {others.length > 0 && (
        <Badge variant="outline" title={targets.map(name).join("\n")}>
          {t("and {n} more", { n: others.length })}
        </Badge>
      )}
    </span>
  );
}

function ModelDialog({
  original,
  initial,
  taken,
  context,
  ready,
  pending,
  error,
  onClose,
  onCommit,
}: {
  original: ModelEntry | null;
  /** What the form starts from; null for an empty one. */
  initial: ModelEntry | null;
  taken: readonly string[];
  context: ModelContext;
  ready: boolean;
  pending: boolean;
  error: unknown;
  onClose: () => void;
  onCommit: (next: ModelEntry | null) => void;
}) {
  const selectable = selectableCredentials(context.credentials);
  const [draft, setDraft] = useState<ModelDraft>(() =>
    initial ? toModelDraft(initial) : newModel(selectable[0]),
  );
  const [showErrors, setShowErrors] = useState(false);
  const errors = showErrors ? validateModel(draft, taken, context) : null;
  const setTargets = (targets: TargetDraft[]) =>
    setDraft((d) => ({ ...d, targets }));

  const submit = () => {
    setShowErrors(true);
    if (!hasErrors(validateModel(draft, taken, context)))
      onCommit(toModelEntry(draft));
  };

  return (
    <EntryDialog
      title={
        original ? t("Edit {name}", { name: original.name }) : t("Add model")
      }
      description={t(
        "Clients ask for the name; the hub sends the request to one of the targets.",
      )}
      pending={pending}
      saveDisabled={!ready}
      error={error}
      onClose={onClose}
      onSubmit={submit}
      remove={
        original
          ? {
              title: t("Delete model {name}?", { name: original.name }),
              description: t("Clients can no longer ask for this name."),
              onConfirm: () => onCommit(null),
            }
          : undefined
      }
    >
      <div className="grid items-start gap-3 sm:grid-cols-2">
        <Field
          label={t("Model name")}
          help={MODEL_HELP.name}
          error={errors?.name}
        >
          {(id, describedBy) => (
            <Input
              id={id}
              className="font-mono"
              placeholder="smart"
              value={draft.name}
              aria-describedby={describedBy}
              aria-invalid={errors?.name ? true : undefined}
              onChange={(e) => {
                const name = e.target.value;
                setDraft((d) => ({ ...d, name }));
              }}
            />
          )}
        </Field>
        <SelectField
          label={t("Strategy")}
          help={MODEL_HELP.strategy}
          value={draft.strategy}
          options={STRATEGIES}
          onChange={(strategy) =>
            setDraft((d) => ({ ...d, strategy: strategy as Strategy }))
          }
        />
      </div>
      <ol className="grid gap-3">
        {draft.targets.map((target, i) => (
          <TargetFields
            key={target.key}
            target={target}
            position={i}
            count={draft.targets.length}
            selectable={selectable}
            context={context}
            errors={errors?.byTarget[i] ?? {}}
            onChange={(next) => setTargets(draft.targets.with(i, next))}
            onMove={(delta) => setTargets(moveItem(draft.targets, i, delta))}
            onRemove={() => setTargets(draft.targets.toSpliced(i, 1))}
          />
        ))}
      </ol>
      {errors?.targets && (
        <p role="alert" className="text-destructive text-xs">
          {errors.targets}
        </p>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-fit"
        onClick={() => setTargets([...draft.targets, newTarget(selectable[0])])}
      >
        <Plus aria-hidden />
        {t("Add target")}
      </Button>
    </EntryDialog>
  );
}

type TargetFieldsProps = {
  target: TargetDraft;
  position: number;
  count: number;
  selectable: readonly string[];
  context: ModelContext;
  errors: TargetErrors;
  onChange: (next: TargetDraft) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
};

function TargetFields({
  target,
  position,
  count,
  selectable,
  context,
  errors,
  onChange,
  onMove,
  onRemove,
}: TargetFieldsProps) {
  const n = position + 1;
  const kind = context.kinds.find(
    (k) =>
      k.kind ===
      context.credentials.find((c) => c.name === target.credential)?.kind,
  );
  const levels = levelsFor(kind);
  const hasLevel = target.thinkingLevel !== UNSET_LEVEL;
  // A stored level the kind no longer offers stays visible rather than
  // being silently replaced; validation flags it.
  const levelOptions = [UNSET_LEVEL, ...levels];
  if (!levelOptions.includes(target.thinkingLevel)) {
    levelOptions.push(target.thinkingLevel);
  }
  return (
    <li>
      <fieldset
        aria-label={t("Target {n}", { n })}
        className="grid gap-3 rounded-lg border p-3"
      >
        <div className="flex items-center gap-1">
          <span className="mr-auto font-medium text-sm">
            {t("Target {n}", { n })}
          </span>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t("Move target {n} up", { n })}
            disabled={position === 0}
            onClick={() => onMove(-1)}
          >
            <ArrowUp aria-hidden />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t("Move target {n} down", { n })}
            disabled={n === count}
            onClick={() => onMove(1)}
          >
            <ArrowDown aria-hidden />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t("Remove target {n}", { n })}
            onClick={onRemove}
          >
            <X aria-hidden />
          </Button>
        </div>
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <Field
            label={t("Credential")}
            help={MODEL_HELP.credential}
            error={errors.credential}
          >
            {(id, describedBy) => (
              <CredentialPicker
                id={id}
                describedBy={describedBy}
                label={t("Credential")}
                value={target.credential}
                credentials={selectable}
                onChange={(credential) =>
                  onChange(withCredential(target, credential, context))
                }
              />
            )}
          </Field>
          <Field
            label={t("Upstream model")}
            help={MODEL_HELP.model}
            error={errors.model}
          >
            {(id, describedBy) => (
              <Input
                id={id}
                className="font-mono"
                placeholder={t("glm-5, or * for the client's")}
                value={target.model}
                aria-describedby={describedBy}
                aria-invalid={errors.model ? true : undefined}
                onChange={(e) => onChange({ ...target, model: e.target.value })}
              />
            )}
          </Field>
          <SelectField
            label={t("Format")}
            help={MODEL_HELP.format}
            value={target.format}
            options={FORMATS}
            onChange={(format) => onChange({ ...target, format })}
          />
          {(levels.length > 0 || hasLevel) && (
            <Field
              label={t("Thinking level")}
              help={MODEL_HELP.thinkingLevel}
              error={errors.thinkingLevel}
            >
              {(id, describedBy) => (
                <OptionSelect
                  id={id}
                  describedBy={describedBy}
                  value={target.thinkingLevel}
                  options={levelOptions.map((v) => ({
                    value: v,
                    label: v === UNSET_LEVEL ? t("Unset") : v,
                  }))}
                  onChange={(thinkingLevel) =>
                    onChange({
                      ...target,
                      thinkingLevel,
                      thinkingForce:
                        thinkingLevel === UNSET_LEVEL
                          ? false
                          : target.thinkingForce,
                    })
                  }
                />
              )}
            </Field>
          )}
        </div>
        {hasLevel && (
          <CheckboxField
            label={t("Override the client's setting")}
            help={MODEL_HELP.thinkingForce}
            checked={target.thinkingForce}
            onChange={(thinkingForce) => onChange({ ...target, thinkingForce })}
          />
        )}
      </fieldset>
    </li>
  );
}
