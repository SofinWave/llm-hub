import {
  ArrowDown,
  ArrowUp,
  Boxes,
  LayoutTemplate,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useConfig, useCredentialKinds, useUpdateModels } from "@/api/queries";
import { CredentialPicker } from "@/components/CredentialPicker";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ListEmpty } from "@/components/ListEmpty";
import { notifySaved, notifySaveFailed } from "@/components/notify";
import { OptionSelect } from "@/components/OptionSelect";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { SaveBar } from "@/components/SaveBar";
import { UnsavedGuard } from "@/components/UnsavedGuard";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSectionDraft } from "@/components/useSectionDraft";
import { t } from "@/i18n";
import {
  FORMATS,
  levelsFor,
  type ModelContext,
  type ModelDraft,
  modelFromSuggestion,
  moveItem,
  newModel,
  newTarget,
  STRATEGIES,
  type Strategy,
  selectableCredentials,
  type TargetDraft,
  toModelsDraft,
  toModelsSection,
  UNSET_LEVEL,
  validateModels,
  withCredential,
} from "./modelsModel";

export function ModelsScreen() {
  const config = useConfig();
  const kindsQuery = useCredentialKinds();
  const update = useUpdateModels();
  const [templateOpen, setTemplateOpen] = useState(false);
  const server = useMemo(
    () => (config.data ? toModelsDraft(config.data) : null),
    [config.data],
  );
  const { draft, dirty, showErrors, edit, discard, revealErrors, saved } =
    useSectionDraft(server, (d) => JSON.stringify(toModelsSection(d)), update);
  const credentials = config.data?.credentials ?? [];
  const kinds = kindsQuery.data?.kinds ?? [];
  const context: ModelContext = { credentials, kinds };
  const selectable = selectableCredentials(credentials);
  const errors = draft ? validateModels(draft, context) : [];

  const editModel = (index: number, patch: Partial<ModelDraft>) =>
    draft && edit(draft.map((m, i) => (i === index ? { ...m, ...patch } : m)));

  const save = () => {
    if (!draft) return;
    revealErrors();
    if (errors.some(Boolean)) return;
    update.mutate(toModelsSection(draft), {
      onSuccess: () => {
        saved(draft);
        notifySaved(t("Models"));
      },
      onError: (e) => notifySaveFailed(t("Models"), e),
    });
  };

  const addModel = () =>
    draft && edit([...draft, newModel(selectable[0] ?? "")]);

  const loadError = config.error ?? kindsQuery.error;

  return (
    <>
      <UnsavedGuard dirty={dirty} />
      <PageHeader
        title={t("Models")}
        description={t(
          "A model is a name clients can ask for: exact (smart) or a wildcard (minimax-*). The proxy sends it to the targets in order, each with its own upstream model, thinking level and wire format. Exact names are checked before wildcards.",
        )}
        actions={
          draft && (
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setTemplateOpen(true)}>
                <LayoutTemplate aria-hidden />
                {t("Add from template")}
              </Button>
              <Button onClick={addModel}>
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
      {update.isError && (
        <ErrorBanner error={update.error} title={t("Not saved")} />
      )}
      {config.isPending && !loadError && <PageSkeleton />}

      {draft && draft.length === 0 && (
        <ListEmpty
          icon={Boxes}
          title={t("No models yet")}
          description={t(
            "Give clients a model name, like “smart” or “minimax-*”, and serve it from one or more credentials.",
          )}
        />
      )}

      {draft && draft.length > 0 && (
        <ol className="space-y-4">
          {draft.map((model, i) => (
            <ModelCard
              key={model.key}
              model={model}
              index={i}
              selectable={selectable}
              context={context}
              error={showErrors ? errors[i] : undefined}
              onChange={(patch) => editModel(i, patch)}
              onDelete={() => edit(draft.filter((_, j) => j !== i))}
            />
          ))}
        </ol>
      )}

      {draft && (
        <TemplateDialog
          open={templateOpen}
          onOpenChange={setTemplateOpen}
          context={context}
          taken={draft.map((m) => m.name.trim())}
          onPick={(model) => {
            edit([...draft, model]);
            setTemplateOpen(false);
          }}
        />
      )}

      <SaveBar
        dirty={dirty}
        pending={update.isPending}
        // Thinking levels are checked against the kinds, which must have loaded.
        saveDisabled={!kindsQuery.data}
        onSave={save}
        onDiscard={discard}
      />
    </>
  );
}

type TemplateDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  context: ModelContext;
  /** Model names already in the draft; their suggestions are not offered. */
  taken: string[];
  onPick: (model: ModelDraft) => void;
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

type ModelCardProps = {
  model: ModelDraft;
  index: number;
  selectable: readonly string[];
  context: ModelContext;
  error: string | undefined;
  onChange: (patch: Partial<ModelDraft>) => void;
  onDelete: () => void;
};

function ModelCard({
  model,
  index,
  selectable,
  context,
  error,
  onChange,
  onDelete,
}: ModelCardProps) {
  const n = index + 1;
  const editTarget = (t: number, next: TargetDraft) =>
    onChange({ targets: model.targets.map((x, j) => (j === t ? next : x)) });
  return (
    <li>
      <Card>
        <CardHeader className="flex flex-row items-center gap-2">
          <Input
            aria-label={t("Name, model {n}", { n })}
            placeholder={t("Name, e.g. smart or minimax-*")}
            className="max-w-xs font-mono font-medium"
            value={model.name}
            onChange={(e) => onChange({ name: e.target.value })}
          />
          <OptionSelect
            label={t("Strategy, model {n}", { n })}
            className="w-40"
            value={model.strategy}
            options={STRATEGIES}
            onChange={(strategy) =>
              onChange({ strategy: strategy as Strategy })
            }
          />
          <Button
            size="icon"
            variant="ghost"
            className="ml-auto"
            aria-label={t("Delete model {n}", { n })}
            onClick={onDelete}
          >
            <Trash2 aria-hidden />
          </Button>
        </CardHeader>
        <CardContent>
          <ol className="space-y-3">
            {model.targets.map((target, t) => (
              <TargetRow
                key={target.key}
                target={target}
                modelNumber={n}
                position={t}
                count={model.targets.length}
                selectable={selectable}
                context={context}
                onChange={(next) => editTarget(t, next)}
                onMove={(delta) =>
                  onChange({ targets: moveItem(model.targets, t, delta) })
                }
                onRemove={() =>
                  onChange({ targets: model.targets.filter((_, j) => j !== t) })
                }
              />
            ))}
          </ol>
          {error && <p className="mt-3 text-destructive text-sm">{error}</p>}
        </CardContent>
        <CardFooter>
          <Button
            variant="outline"
            size="sm"
            aria-label={t("Add target, model {n}", { n })}
            onClick={() =>
              onChange({
                targets: [...model.targets, newTarget(selectable[0])],
              })
            }
          >
            <Plus aria-hidden />
            {t("Add target")}
          </Button>
        </CardFooter>
      </Card>
    </li>
  );
}

type TargetRowProps = {
  target: TargetDraft;
  /** 1-based model number, used in accessible names. */
  modelNumber: number;
  position: number;
  count: number;
  selectable: readonly string[];
  context: ModelContext;
  onChange: (next: TargetDraft) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
};

function TargetRow({
  target,
  modelNumber,
  position,
  count,
  selectable,
  context,
  onChange,
  onMove,
  onRemove,
}: TargetRowProps) {
  const kind = context.kinds.find(
    (k) =>
      k.kind ===
      context.credentials.find((c) => c.name === target.credential)?.kind,
  );
  const forceId = useId();
  const label = t("model {modelNumber} target {position}", {
    modelNumber,
    position: position + 1,
  });
  const levels = levelsFor(kind);
  const hasLevel = target.thinkingLevel !== UNSET_LEVEL;
  // A stored level the kind no longer offers stays visible rather than
  // being silently replaced; validation flags it.
  const levelOptions = [UNSET_LEVEL, ...levels];
  if (!levelOptions.includes(target.thinkingLevel)) {
    levelOptions.push(target.thinkingLevel);
  }
  return (
    <li className="grid gap-2 rounded-lg border p-3 sm:grid-cols-[1.5rem_1fr_1fr_auto] sm:items-center">
      <span className="text-muted-foreground text-xs tabular-nums sm:text-right">
        {position + 1}
      </span>
      <CredentialPicker
        label={t("Credential, {label}", { label })}
        value={target.credential}
        credentials={selectable}
        onChange={(credential) =>
          onChange(withCredential(target, credential, context))
        }
      />
      <Input
        aria-label={t("Upstream model, {label}", { label })}
        placeholder={t("Upstream model, or * for the client's")}
        className="font-mono"
        value={target.model}
        onChange={(e) => onChange({ ...target, model: e.target.value })}
      />
      <div className="flex">
        <Button
          size="icon"
          variant="ghost"
          aria-label={t("Move target {position} up, model {modelNumber}", {
            position: position + 1,
            modelNumber,
          })}
          disabled={position === 0}
          onClick={() => onMove(-1)}
        >
          <ArrowUp aria-hidden />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t("Move target {position} down, model {modelNumber}", {
            position: position + 1,
            modelNumber,
          })}
          disabled={position === count - 1}
          onClick={() => onMove(1)}
        >
          <ArrowDown aria-hidden />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t("Remove target {position}, model {modelNumber}", {
            position: position + 1,
            modelNumber,
          })}
          onClick={onRemove}
        >
          <X aria-hidden />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-3 sm:col-start-2 sm:col-end-5">
        {(levels.length > 0 || hasLevel) && (
          <OptionSelect
            label={t("Thinking level, {label}", { label })}
            className="w-44"
            value={target.thinkingLevel}
            options={levelOptions.map((v) => ({
              value: v,
              label:
                v === UNSET_LEVEL
                  ? t("Thinking: unset")
                  : t("Thinking: {v}", { v }),
            }))}
            onChange={(thinkingLevel) =>
              onChange({
                ...target,
                thinkingLevel,
                thinkingForce:
                  thinkingLevel === UNSET_LEVEL ? false : target.thinkingForce,
              })
            }
          />
        )}
        {hasLevel && (
          <div className="flex items-center gap-2 text-sm">
            <Checkbox
              id={forceId}
              aria-label={t("Force thinking level, {label}", { label })}
              checked={target.thinkingForce}
              onCheckedChange={(c) =>
                onChange({ ...target, thinkingForce: c === true })
              }
            />
            <Label htmlFor={forceId}>
              {t("Override the client's setting")}
            </Label>
          </div>
        )}
        <OptionSelect
          label={t("Format, {label}", { label })}
          className="w-48"
          value={target.format}
          options={FORMATS.map((f) => ({
            value: f.value,
            label:
              f.value === ""
                ? t("Format: default")
                : t("Format: {label}", { label: f.label }),
          }))}
          onChange={(format) => onChange({ ...target, format })}
        />
      </div>
    </li>
  );
}
