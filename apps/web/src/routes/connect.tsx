import { useSearch } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useMyModels } from "@/api/queries";
import { ChoiceGroup } from "@/components/common/ChoiceGroup";
import { CopyBlock } from "@/components/common/CopyBlock";
import { KeysLink } from "@/components/KeysLink";
import { PageHeader } from "@/components/PageHeader";
import { SectionCard } from "@/components/SectionCard";
import { Input } from "@/components/ui/input";
import { rich, t } from "@/i18n";
import { Field, SelectField } from "./accounts/fields";
import { CONNECT_TOOLS, KEY_COMMAND } from "./connectTools";
import { exampleRequest, isWildcard } from "./modelsModel";

const OTHER = "other";
/** Stands for "type a name"; a model name cannot hold a space. */
const TYPED = "type a name";

export function ConnectScreen() {
  const { model } = useSearch({ from: "/app/connect" });
  const { data } = useMyModels();
  // The guide is of use without the list, so it does not wait for it.
  const names = (data ?? []).filter((name) => !isWildcard(name));
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("Connect a tool")}
        description={t(
          "Point a coding tool at the hub, and it uses the models set up here.",
        )}
      />
      <Guide names={names} asked={model} />
      <Problems />
    </div>
  );
}

function Guide({
  names,
  asked,
}: {
  names: readonly string[];
  asked: string | undefined;
}) {
  const origin = window.location.origin;
  const [toolId, setToolId] = useState(CONNECT_TOOLS[0].id);
  const [picked, setPicked] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const linked = names.find((name) => name === asked);
  const choice = picked ?? linked ?? names[0] ?? TYPED;
  const model = (choice === TYPED ? typed.trim() : choice) || "smart";
  const tool = CONNECT_TOOLS.find((c) => c.id === toolId);
  const label = tool?.label ?? "curl";
  return (
    <>
      <SectionCard title={t("1. Choose the tool and the model")}>
        <ChoiceGroup
          label={t("Tool")}
          options={[
            ...CONNECT_TOOLS.map((c) => ({ value: c.id, label: c.label })),
            { value: OTHER, label: t("Another tool") },
          ]}
          value={toolId}
          onChange={setToolId}
        />
        <div className="grid items-start gap-3 sm:grid-cols-2">
          {names.length > 0 && (
            <SelectField
              label={t("Model")}
              value={choice}
              options={[
                ...names.map((name) => ({ value: name, label: name })),
                { value: TYPED, label: t("Another name…") },
              ]}
              onChange={setPicked}
            />
          )}
          {choice === TYPED && (
            <Field
              label={t("Model name")}
              hint={t(
                "A name from the Models screen, or credential/model to use one account directly.",
              )}
            >
              {(id, describedBy) => (
                <Input
                  id={id}
                  aria-describedby={describedBy}
                  className="font-mono"
                  placeholder="smart"
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                />
              )}
            </Field>
          )}
        </div>
      </SectionCard>

      <SectionCard
        title={t("2. Give it a key")}
        description={t(
          "Create a key that may call this model, then put it in ~/.zshrc or ~/.bashrc and open a new terminal.",
        )}
        action={<KeysLink />}
      >
        <CopyBlock label={t("Key variable")} value={KEY_COMMAND} />
      </SectionCard>

      <SectionCard title={t("3. Set it up and run it")}>
        {tool?.config && (
          <>
            <p className="text-sm">
              {rich(
                "Add this to {file}. If the file has settings already, keep them and add these.",
                { file: <code>{tool.file}</code> },
              )}
            </p>
            <CopyBlock
              label={t("Config for {app}", { app: label })}
              value={tool.config(origin, model)}
            />
          </>
        )}
        {!tool && <Addresses origin={origin} />}
        <p className="text-sm">
          {tool
            ? t("Then run this in a terminal:")
            : t("Try the key and the model in a terminal:")}
        </p>
        <CopyBlock
          label={t("Command for {app}", { app: label })}
          value={
            tool
              ? tool.run(origin, model)
              : exampleRequest(origin, model, "$LLM_HUB_API_KEY")
          }
        />
        {tool?.note && (
          <p className="text-muted-foreground text-sm">{tool.note}</p>
        )}
      </SectionCard>
    </>
  );
}

function Addresses({ origin }: { origin: string }) {
  return (
    <>
      <p className="text-sm">
        {t("Use the address for the kind of API the tool speaks:")}
      </p>
      <CopyBlock label={t("Address for Anthropic tools")} value={origin} />
      <CopyBlock label={t("Address for OpenAI tools")} value={`${origin}/v1`} />
      <p className="text-muted-foreground text-sm">
        {t(
          "The first is for Anthropic-style tools, the second for OpenAI-style ones (Chat Completions and Responses).",
        )}
      </p>
    </>
  );
}

function Problems() {
  const problems: [string, ReactNode][] = [
    [
      "401",
      t("The key is wrong, expired or revoked, or the tool did not get it."),
    ],
    ["403", t("The key may not call this model. Create one that may.")],
    [
      "404",
      t(
        "The address is off by /v1. Some tools add it themselves: try with and without it.",
      ),
    ],
    [
      "400",
      t(
        "“no model entry matches”: the hub has no such name. Check it on the Models screen.",
      ),
    ],
  ];
  return (
    <SectionCard title={t("When it does not work")}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        {problems.map(([code, text]) => (
          <div key={code} className="contents">
            <dt className="font-mono">{code}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </SectionCard>
  );
}
