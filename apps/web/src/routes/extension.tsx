import { useEffect, useState } from "react";
import { useExtension, useUpdateMuseVideoSettings } from "@/api/queries";
import type { components } from "@/api/schema";
import { useCan } from "@/auth/session";
import { ErrorBanner } from "@/components/ErrorBanner";
import { KeysLink } from "@/components/KeysLink";
import { notifySaved, notifySaveFailed } from "@/components/notify";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { rich, t } from "@/i18n";
import { FieldHelpProvider } from "./accounts/FieldHelpPanel";
import { Field } from "./accounts/fields";
import { EXTENSION_HELP } from "./formHelp";

type Info = components["schemas"]["ExtensionInfo"];
type MuseVideo = components["schemas"]["MuseVideoInfo"];
type Job = components["schemas"]["MuseVideoJobDto"];

export const MIN_TIMEOUT_SECS = 60;
export const MAX_TIMEOUT_SECS = 7200;

const TAB_LABELS: Record<string, string> = {
  ready: t("muse.ai tab ready"),
  loading: t("muse.ai tab loading"),
  missing: t("muse.ai tab not open yet (opens with the first video)"),
  signed_out: t("muse.ai is signed out — sign in to muse.ai in Chrome"),
};

function timeoutError(value: string) {
  const v = value.trim();
  const n = Number(v);
  return /^\d+$/.test(v) && n >= MIN_TIMEOUT_SECS && n <= MAX_TIMEOUT_SECS
    ? undefined
    : t("Timeout must be {min} to {max} seconds", {
        min: MIN_TIMEOUT_SECS,
        max: MAX_TIMEOUT_SECS,
      });
}

function StatusSection({ info }: { info: Info }) {
  const s = info.status;
  return (
    <SectionCard title={t("Status")}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={s.connected ? "default" : "destructive"}>
          {s.connected ? t("Connected") : t("Not connected")}
        </Badge>
        {s.connected && s.tab && (
          <span className="text-sm">{TAB_LABELS[s.tab] ?? s.tab}</span>
        )}
        {s.busy && (
          <Badge variant="secondary">
            {s.queue_len > 0
              ? t("Rendering, {n} waiting", { n: s.queue_len })
              : t("Rendering")}
          </Badge>
        )}
      </div>
      {!s.connected && (
        <p className="text-muted-foreground text-sm">
          {t(
            "Open Chrome with the LLM Hub extension installed and your key set.",
          )}
        </p>
      )}
      {s.extension_version && (
        <p className="text-muted-foreground text-xs">
          {t("Extension {version}", { version: s.extension_version })}
        </p>
      )}
      {s.last_error && (
        <p className="text-muted-foreground text-xs">
          {t("Last error: {error}", { error: s.last_error })}
        </p>
      )}
    </SectionCard>
  );
}

function ConnectSection() {
  return (
    <SectionCard
      title={t("Connect your browser")}
      description={t(
        "Your apps only ever use the browser connected with your own key.",
      )}
      action={<KeysLink />}
    >
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        {/* The web image carries the zip; the dev server has none. */}
        {import.meta.env.PROD ? (
          <>
            <li>
              {rich("Download {file} and unzip it.", {
                file: (
                  <a
                    className="underline"
                    href={`${import.meta.env.BASE_URL}llm-hub-extension.zip`}
                    download
                  >
                    llm-hub-extension.zip
                  </a>
                ),
              })}
            </li>
            <li>
              {rich(
                "In Chrome open {page}, turn on Developer mode, choose {button} and pick the {folder} folder. Keep the folder: Chrome runs the extension from it.",
                {
                  page: <code>chrome://extensions</code>,
                  button: <em>Load unpacked</em>,
                  folder: <code>llm-hub-extension</code>,
                },
              )}
            </li>
          </>
        ) : (
          <li>
            {rich(
              "Run {command} in {folder}, then in Chrome open {page}, turn on Developer mode, choose {button} and pick {output}.",
              {
                command: <code>bun install &amp;&amp; bun run build</code>,
                folder: <code>apps/extension</code>,
                page: <code>chrome://extensions</code>,
                button: <em>Load unpacked</em>,
                output: <code>apps/extension/dist</code>,
              },
            )}
          </li>
        )}
        <li>
          {rich(
            "In the extension's settings, set the hub URL to {url} and paste a key that has the {permission} permission.",
            {
              url: <code>{window.location.origin}</code>,
              permission: <code>extension.connect</code>,
            },
          )}
        </li>
      </ol>
    </SectionCard>
  );
}

function TimeoutForm({ info }: { info: MuseVideo }) {
  const update = useUpdateMuseVideoSettings();
  const [value, setValue] = useState(String(info.job_timeout_secs));
  const [showError, setShowError] = useState(false);
  useEffect(
    () => setValue(String(info.job_timeout_secs)),
    [info.job_timeout_secs],
  );
  const error = showError ? timeoutError(value) : undefined;
  const dirty = value.trim() !== String(info.job_timeout_secs);
  const save = () => {
    setShowError(true);
    if (timeoutError(value)) return;
    update.mutate(
      { job_timeout_secs: Number(value.trim()) },
      {
        onSuccess: () => {
          setShowError(false);
          notifySaved(t("Job timeout"));
        },
        onError: (e) => notifySaveFailed(t("Job timeout"), e),
      },
    );
  };
  return (
    <div className="space-y-2">
      <h3 className="font-medium text-sm">{t("Job timeout")}</h3>
      <p className="text-muted-foreground text-sm">
        {t(
          "How long one video may render before it is cancelled. While muse.ai still shows it working, it gets half as long again once.",
        )}
      </p>
      <div className="flex items-end gap-2">
        <FieldHelpProvider>
          <div className="w-48">
            <Field
              label={t("Timeout (seconds)")}
              help={EXTENSION_HELP.timeout}
              error={error}
            >
              {(id, describedBy) => (
                <Input
                  id={id}
                  inputMode="numeric"
                  value={value}
                  aria-describedby={describedBy}
                  aria-invalid={error ? true : undefined}
                  onChange={(e) => setValue(e.target.value)}
                />
              )}
            </Field>
          </div>
        </FieldHelpProvider>
        <Button
          onClick={save}
          disabled={!dirty || update.isPending}
          className={error ? "mb-5" : undefined}
        >
          {t("Save")}
        </Button>
      </div>
      {update.error != null && (
        <ErrorBanner error={update.error} title={t("Not saved")} />
      )}
    </div>
  );
}

const STATE_LABELS: Record<string, string> = {
  queued: t("Queued"),
  running: t("Rendering"),
  done: t("Done"),
  failed: t("Failed"),
};

function JobRow({ job }: { job: Job }) {
  return (
    <li className="space-y-1 border-b py-2 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <Badge
          variant={
            job.state === "failed"
              ? "destructive"
              : job.state === "done"
                ? "default"
                : "secondary"
          }
        >
          {STATE_LABELS[job.state] ?? job.state}
        </Badge>
        <span className="text-muted-foreground text-xs">
          {new Date(job.created_at_ms).toLocaleString()}
        </span>
        {job.file_name && (
          <a
            className="text-primary text-sm underline-offset-4 hover:underline"
            href={`/muse-videos/${job.file_name}`}
            target="_blank"
            rel="noreferrer"
          >
            {job.file_name}
          </a>
        )}
      </div>
      <p className="text-sm">{job.prompt}</p>
      {job.state === "failed" && (
        <p className="text-destructive text-xs">
          {job.error_code}: {job.error}
        </p>
      )}
      {(job.state === "running" || job.state === "queued") && job.progress && (
        <p className="text-muted-foreground text-xs">{job.progress}</p>
      )}
    </li>
  );
}

function RecentVideos({ info }: { info: MuseVideo }) {
  return (
    <div className="space-y-2">
      <h3 className="font-medium text-sm">{t("Recent videos")}</h3>
      <p className="text-muted-foreground text-sm">
        {rich(
          "Saved on the hub in {videos}. Put first-frame images in {inputs}. The list is kept in memory and clears when the proxy restarts; the files stay.",
          {
            videos: <code>{info.videos_dir}</code>,
            inputs: <code>{info.inputs_dir}</code>,
          },
        )}
      </p>
      {info.recent.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("No videos since the proxy started.")}
        </p>
      ) : (
        <ul aria-label={t("Recent videos")}>
          {info.recent.map((job) => (
            <JobRow key={job.job_id} job={job} />
          ))}
        </ul>
      )}
    </div>
  );
}

function MuseVideoSection({ info }: { info: MuseVideo }) {
  const canSet = useCan("settings.write");
  return (
    <SectionCard
      title={t("Muse video")}
      description={t(
        "Makes videos with muse.ai. Sign in to muse.ai in that Chrome; the extension opens its own muse.ai window and leaves your other tabs alone.",
      )}
    >
      {canSet && <TimeoutForm info={info} />}
      <RecentVideos info={info} />
    </SectionCard>
  );
}

export function ExtensionScreen() {
  const extension = useExtension();
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("Extension")}
        description={t(
          "Lets AI apps work through your own Chrome, where you are signed in.",
        )}
      />
      {extension.error != null && !extension.data && (
        <ErrorBanner
          error={extension.error}
          onRetry={() => extension.refetch()}
        />
      )}
      {!extension.data && extension.error == null && <PageSkeleton rows={4} />}
      {extension.data && (
        <>
          <StatusSection info={extension.data} />
          <ConnectSection />
          <MuseVideoSection info={extension.data.muse_video} />
        </>
      )}
    </div>
  );
}
