import { ArrowDown, ArrowUp, Boxes, ChevronRight, Plus, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useConfig, useCredentialKinds, useUpdateModels } from "@/api/queries";
import { CopyButton } from "@/components/CopyButton";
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
import { useCredentialLabel } from "@/components/useCredentialLabel";
import { useEntryEditor } from "@/components/useEntryEditor";
import { t } from "@/i18n";
import { CheckboxField, Field, SelectField } from "./accounts/fields";
import { EntryDialog } from "./EntryDialog";
import { MODEL_HELP } from "./formHelp";
import {
  describeModel,
  exampleRequest,
  FORMATS,
  hasErrors,
  isWildcard,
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
  targetLabel,
  toModelDraft,
  toModelEntry,
  UNSET_LEVEL,
  validateModel,
  withCredential,
} from "./modelsModel";
import { PurposeList } from "./PurposeList";
import { RouteCheck } from "./RouteCheck";

export function ModelsScreen() {
  const config = useConfig();
  const kindsQuery = useCredentialKinds();
  const [adding, setAdding] = useState(false);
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
          "An app sends the hub a model name. This list decides which account and which real model answer it. Changes apply on save.",
        )}
        actions={
          config.data && (
            <Button onClick={() => setAdding(true)}>
              <Plus aria-hidden />
              {t("Add model")}
            </Button>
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
        <div className="grid gap-4">
          <ListEmpty
            icon={Boxes}
            title={t("No models yet")}
            description={t(
              "Until you add one, apps can only ask for a credential directly, like “my-claude/claude-opus-5-6”. What do you need?",
            )}
          />
          <PurposeList
            credentials={selectableCredentials(context.credentials)}
            onPick={editor.add}
          />
        </div>
      )}
      {models.length > 0 && (
        <div className="grid gap-4">
          <RouteCheck />
          <ModelsTable models={models} onOpen={editor.open} />
        </div>
      )}

      <AddModelDialog
        open={adding}
        onOpenChange={setAdding}
        context={context}
        taken={models.map((m) => m.name)}
        onPick={(model) => {
          setAdding(false);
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

type AddModelDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  context: ModelContext;
  /** Model names already in the list; their suggestions are not offered. */
  taken: string[];
  onPick: (model: ModelEntry) => void;
};

/** Asks what the model is for, then offers what the credentials' kinds suggest. */
function AddModelDialog({
  open,
  onOpenChange,
  context,
  taken,
  onPick,
}: AddModelDialogProps) {
  const labelOf = useCredentialLabel();
  const usable = selectableCredentials(context.credentials);
  const offers = context.credentials
    .filter((c) => usable.includes(c.name))
    .flatMap((c) =>
      (context.kinds.find((k) => k.kind === c.kind)?.suggested_models ?? [])
        .filter((s) => !taken.includes(s.name))
        .map((suggestion) => ({ credential: c.name, suggestion })),
    );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("What do you need?")}</DialogTitle>
          <DialogDescription>
            {t("Pick the closest one. You can change everything afterwards.")}
          </DialogDescription>
        </DialogHeader>
        <PurposeList credentials={usable} onPick={onPick} />
        {offers.length > 0 && (
          <section className="grid gap-2">
            <h3 className="font-medium text-sm">
              {t("Ready-made for your credentials")}
            </h3>
            <ul className="grid gap-2 sm:grid-cols-2">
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
                    <span className="truncate text-muted-foreground">
                      {t("via {credential}", {
                        credential: labelOf(credential),
                      })}
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          </section>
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
            <TableHead>{t("With several targets")}</TableHead>
            <TableHead>{t("Targets")}</TableHead>
            <TableHead className="sr-only">{t("Copy")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {models.map((model) => (
            <TableRow
              key={model.name}
              className="h-12 cursor-pointer"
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
              {/* Copying must not open the row. */}
              <TableCell
                className="text-right"
                onClick={(e) => e.stopPropagation()}
              >
                {!isWildcard(model.name) && (
                  <CopyButton
                    value={model.name}
                    label={t("Copy {label}", { label: model.name })}
                  />
                )}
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
  const [first, ...others] = targets;
  const labelOf = useCredentialLabel();
  const nameOf = ({ credential, model }: ModelEntry["targets"][number]) =>
    targetLabel({ credential: labelOf(credential), model });
  return (
    <span className="flex items-center gap-2 whitespace-nowrap">
      {first && nameOf(first)}
      {others.length > 0 && (
        <Badge variant="outline" title={targets.map(nameOf).join("\n")}>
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
  const labelOf = useCredentialLabel();
  const summary = describeModel({
    ...draft,
    targets: draft.targets.map((target) => ({
      ...target,
      credential: labelOf(target.credential),
    })),
  });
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
          required
          error={errors?.name}
        >
          {(id, describedBy) => (
            <Input
              id={id}
              className="font-mono"
              placeholder="smart"
              aria-required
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
        {draft.targets.length > 1 && (
          <SelectField
            label={t("With several targets")}
            help={MODEL_HELP.strategy}
            value={draft.strategy}
            options={STRATEGIES}
            onChange={(strategy) =>
              setDraft((d) => ({ ...d, strategy: strategy as Strategy }))
            }
          />
        )}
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
      {summary && (
        <p role="status" className="rounded-lg bg-muted p-3 text-sm">
          {summary}
        </p>
      )}
      {original && <HowToCall name={original.name} />}
    </EntryDialog>
  );
}

/** For the name as saved: an app cannot use an edit that is not saved yet. */
function HowToCall({ name }: { name: string }) {
  const command = exampleRequest(window.location.origin, name);
  return (
    <details>
      <summary className="cursor-pointer font-medium text-sm">
        {t("Call it from an app")}
      </summary>
      <div className="mt-2 grid justify-items-start gap-2">
        <pre className="max-w-full overflow-x-auto rounded-lg border p-3 font-mono text-xs">
          {command}
        </pre>
        <CopyButton value={command} label={t("Copy the example request")} />
      </div>
    </details>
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
  const [advanced, setAdvanced] = useState(false);
  // An error in there must be seen.
  const showAdvanced = advanced || errors.thinkingLevel !== undefined;
  const chosen = [
    FORMATS.find((f) => f.value !== "" && f.value === target.format)?.label,
    hasLevel ? target.thinkingLevel : undefined,
  ].filter((v) => v !== undefined);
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
            required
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
            label={t("Model at the provider")}
            help={MODEL_HELP.model}
            required
            error={errors.model}
          >
            {(id, describedBy) => (
              <Input
                id={id}
                className="font-mono"
                placeholder={t("glm-5, or * for the same name")}
                aria-required
                value={target.model}
                aria-describedby={describedBy}
                aria-invalid={errors.model ? true : undefined}
                onChange={(e) => onChange({ ...target, model: e.target.value })}
              />
            )}
          </Field>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 w-fit"
          aria-expanded={showAdvanced}
          onClick={() => setAdvanced(!showAdvanced)}
        >
          <ChevronRight
            aria-hidden
            className={showAdvanced ? "rotate-90" : undefined}
          />
          {t("Advanced")}
          {chosen.length > 0 && (
            <span className="text-muted-foreground">{chosen.join(", ")}</span>
          )}
        </Button>
        {showAdvanced && (
          <>
            <div className="grid items-start gap-3 sm:grid-cols-2">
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
                onChange={(thinkingForce) =>
                  onChange({ ...target, thinkingForce })
                }
              />
            )}
          </>
        )}
      </fieldset>
    </li>
  );
}
