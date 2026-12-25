import { useSearch } from "@tanstack/react-router";
import { Package, SquareTerminal } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useMyModels } from "@/api/queries";
import { CopyBlock } from "@/components/common/CopyBlock";
import { KeysLink } from "@/components/KeysLink";
import { PageHeader } from "@/components/PageHeader";
import { SectionCard } from "@/components/SectionCard";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { rich, t } from "@/i18n";
import { FieldHelpProvider, HelpButton } from "./accounts/FieldHelpPanel";
import type { FieldHelp } from "./accounts/fieldHelp";
import { Field, SelectField } from "./accounts/fields";
import {
  CONNECT_TOOLS,
  type ConnectTool,
  configHelp,
  KEY_COMMAND,
  miseCommand,
  miseConfig,
  miseHelp,
  terminalVariables,
  variablesHelp,
} from "./connectTools";
import { CONNECT_HELP } from "./formHelp";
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
      <FieldHelpProvider>
        <Guide names={names} asked={model} />
      </FieldHelpProvider>
      <Problems />
    </div>
  );
}

/** A line of text with a "?" that explains what follows it. */
function Explained({
  label,
  help,
  children,
}: {
  /** What the "?" explains, for screen readers. */
  label: string;
  help: FieldHelp;
  children: ReactNode;
}) {
  return (
    <div className="text-sm">
      {children}{" "}
      <span className="inline-block align-middle">
        <HelpButton topic={help} label={label} />
      </span>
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
  return (
    <Tabs value={toolId} onValueChange={setToolId} className="gap-6">
      <SectionCard title={t("1. Choose the tool and the model")}>
        <div className="grid gap-1.5">
          <Explained label={t("Tool")} help={CONNECT_HELP.tool}>
            <span className="font-medium">{t("Tool")}</span>
          </Explained>
          <TabsList
            aria-label={t("Tool")}
            className="max-w-full flex-wrap justify-start group-data-horizontal/tabs:h-auto"
          >
            {[...CONNECT_TOOLS, { id: OTHER, label: t("Another tool") }].map(
              ({ id, label }) => (
                <TabsTrigger key={id} value={id} className="h-7 flex-none px-3">
                  {label}
                </TabsTrigger>
              ),
            )}
          </TabsList>
        </div>
        <div className="grid items-start gap-3 sm:grid-cols-2">
          {names.length > 0 && (
            <SelectField
              label={t("Model")}
              help={CONNECT_HELP.model}
              required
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
              help={CONNECT_HELP.modelName}
              required
              hint={t(
                "A name from the Models screen, or credential/model to use one account directly.",
              )}
            >
              {(id, describedBy) => (
                <Input
                  id={id}
                  aria-describedby={describedBy}
                  aria-required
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
        <div className="space-y-1.5">
          <Explained label="LLM_HUB_API_KEY" help={CONNECT_HELP.key}>
            <code>LLM_HUB_API_KEY</code>
          </Explained>
          <CopyBlock label={t("Key variable")} value={KEY_COMMAND} />
        </div>
      </SectionCard>

      <SectionCard title={t("3. Set it up and run it")}>
        <TabsContent value={toolId} className="space-y-3">
          {tool ? (
            <ToolSetup tool={tool} origin={origin} model={model} />
          ) : (
            <>
              <Addresses origin={origin} />
              <p className="text-sm">
                {t("Try the key and the model in a terminal:")}
              </p>
              <CopyBlock
                label={t("Command for {app}", { app: "curl" })}
                value={exampleRequest(origin, model, "$LLM_HUB_API_KEY")}
              />
            </>
          )}
        </TabsContent>
      </SectionCard>
    </Tabs>
  );
}

function ToolSetup({
  tool,
  origin,
  model,
}: {
  tool: ConnectTool;
  origin: string;
  model: string;
}) {
  const app = tool.label;
  const config = tool.config && (
    <>
      <Explained label={t("Config for {app}", { app })} help={configHelp(tool)}>
        {rich(
          "Add this to {file}. If the file has settings already, keep them and add these.",
          { file: <code>{tool.file}</code> },
        )}
      </Explained>
      <CopyBlock
        label={t("Config for {app}", { app })}
        value={tool.config(origin, model)}
      />
    </>
  );
  const note = tool.note && (
    <p className="text-muted-foreground">{tool.note}</p>
  );
  return (
    <Tabs defaultValue="terminal" className="gap-4">
      <div className="flex items-center gap-1">
        <TabsList aria-label={t("How to set it up")}>
          <TabsTrigger value="terminal" className="px-2 sm:px-3">
            <SquareTerminal aria-hidden className="max-sm:hidden" />
            {t("Run now in a terminal")}
          </TabsTrigger>
          <TabsTrigger value="mise" className="px-2 sm:px-3">
            <Package aria-hidden className="max-sm:hidden" />
            {t("Set up with mise.dev")}
          </TabsTrigger>
        </TabsList>
        <HelpButton topic={CONNECT_HELP.setup} label={t("How to set it up")} />
      </div>
      <TabsContent value="terminal" className="space-y-3">
        {config}
        <Explained
          label={t("Variables in the terminal")}
          help={variablesHelp(tool)}
        >
          {t("Set this in the terminal, then open {app} there:", { app })}
        </Explained>
        <CopyBlock
          label={t("Variables for {app}", { app })}
          value={terminalVariables(tool, origin, model)}
        />
        {note}
      </TabsContent>
      <TabsContent value="mise" className="space-y-3">
        {config}
        <Explained
          label={t("mise.toml for {app}", { app })}
          help={miseHelp(tool)}
        >
          {rich(
            "With {mise} installed, put this in {file} in your project. It installs {app} and applies only in that folder.",
            {
              mise: (
                <a
                  className="underline underline-offset-4"
                  href="https://mise.jdx.dev/"
                  target="_blank"
                  rel="noreferrer"
                >
                  mise
                </a>
              ),
              file: <code>mise.toml</code>,
              app,
            },
          )}
        </Explained>
        <CopyBlock
          label={t("mise.toml for {app}", { app })}
          value={miseConfig(tool, origin, model)}
        />
        <p>{t("Then run this in the project folder:")}</p>
        <CopyBlock
          label={t("Command for {app}", { app })}
          value={miseCommand(tool, model)}
        />
        {note}
      </TabsContent>
    </Tabs>
  );
}

function Addresses({ origin }: { origin: string }) {
  return (
    <>
      <Explained label={t("Addresses")} help={CONNECT_HELP.addresses}>
        {t("Use the address for the kind of API the tool speaks:")}
      </Explained>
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
