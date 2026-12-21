import { ExternalLink, RefreshCw, Settings } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

interface BridgeState {
  connection?: string;
  tab?: string;
  job?: { prompt: string } | null;
}

const LABELS: Record<string, string> = {
  connected: "Connected",
  disconnected: "Not connected (retrying)",
  no_token: "No bridge token — open Settings",
  error: "Error",
  ready: "Ready",
  loading: "Loading",
  missing: "Not open",
  signed_out: "Signed out — sign in to muse.ai",
};

function connectionVariant(
  connection?: string,
): "default" | "secondary" | "destructive" {
  if (connection === "connected") return "default";
  if (connection === "error" || connection === "no_token") return "destructive";
  return "secondary";
}

function labelFor(value?: string): string {
  if (!value) return "…";
  return LABELS[value] ?? value;
}

export function PopupApp() {
  const [state, setState] = useState<BridgeState>({});

  useEffect(() => {
    const load = () => {
      void chrome.storage.session.get("bridgeState").then(({ bridgeState }) => {
        setState((bridgeState as BridgeState | undefined) ?? {});
      });
    };

    load();
    const handleChange = (
      _changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area === "session") load();
    };
    chrome.storage.onChanged.addListener(handleChange);
    return () => chrome.storage.onChanged.removeListener(handleChange);
  }, []);

  const jobText = state.job ? state.job.prompt.slice(0, 80) : "None";

  return (
    <main className="w-[320px] space-y-4 bg-background p-4 text-foreground">
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <img src="./icon.svg" alt="" className="size-5 shrink-0" />
          <h1 className="font-heading text-sm font-semibold">LLM Hub</h1>
        </div>
        <Badge variant={connectionVariant(state.connection)}>
          {labelFor(state.connection)}
        </Badge>
      </header>

      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 rounded-lg border bg-card p-3 text-xs">
        <dt className="text-muted-foreground">Proxy</dt>
        <dd className="break-words">{labelFor(state.connection)}</dd>
        <dt className="text-muted-foreground">muse.ai tab</dt>
        <dd className="break-words">{labelFor(state.tab)}</dd>
        <dt className="text-muted-foreground">Job</dt>
        <dd className="break-words">{jobText}</dd>
      </dl>

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() => void chrome.runtime.sendMessage({ kind: "open_tab" })}
        >
          <ExternalLink data-icon="inline-start" />
          Open muse.ai
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void chrome.runtime.sendMessage({ kind: "reconnect" })}
        >
          <RefreshCw data-icon="inline-start" />
          Reconnect
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void chrome.runtime.openOptionsPage()}
        >
          <Settings data-icon="inline-start" />
          Settings
        </Button>
      </div>
    </main>
  );
}
