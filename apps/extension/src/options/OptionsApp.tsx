import { Eye, EyeOff } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const DEFAULT_PROXY_URL = "http://127.0.0.1:8787";

export function OptionsApp() {
  const [proxyUrl, setProxyUrl] = useState(DEFAULT_PROXY_URL);
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [status, setStatus] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    void chrome.storage.local
      .get(["proxyUrl", "token"])
      .then(({ proxyUrl: storedUrl, token: storedToken }) => {
        setProxyUrl(
          typeof storedUrl === "string" && storedUrl
            ? storedUrl
            : DEFAULT_PROXY_URL,
        );
        setToken(typeof storedToken === "string" ? storedToken : "");
      });

    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleaned = proxyUrl.trim().replace(/\/+$/, "") || DEFAULT_PROXY_URL;
    try {
      new URL(cleaned);
    } catch {
      setStatus({ text: "Not a valid URL", isError: true });
      return;
    }

    await chrome.storage.local.set({ proxyUrl: cleaned, token: token.trim() });
    setProxyUrl(cleaned);
    setStatus({ text: "Saved", isError: false });

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => setStatus(null), 2000);
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-lg items-start px-4 py-12">
      <Card className="w-full">
        <CardHeader>
          <div className="flex items-center gap-3">
            <img src="./icon.svg" alt="" className="size-7 shrink-0" />
            <div>
              <CardTitle>LLM Hub</CardTitle>
              <CardDescription>
                Connects your signed-in browser sessions to LLM Hub.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="space-y-1.5">
              <Label htmlFor="proxyUrl">Hub URL</Label>
              <Input
                id="proxyUrl"
                placeholder={DEFAULT_PROXY_URL}
                value={proxyUrl}
                onChange={(e) => setProxyUrl(e.target.value)}
              />
              <p className="text-muted-foreground text-xs">
                The address you open LLM Hub at.
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-1">
                <Label htmlFor="token">Key</Label>
                <span
                  aria-hidden
                  className="text-destructive text-sm leading-none"
                >
                  *
                </span>
              </div>
              <div className="relative">
                <Input
                  id="token"
                  type={showToken ? "text" : "password"}
                  autoComplete="off"
                  aria-required
                  className="pr-9"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  className="absolute inset-y-0 right-1 my-auto text-muted-foreground"
                  aria-label={
                    showToken ? "Hide typed value" : "Show typed value"
                  }
                  aria-controls="token"
                  onClick={() => setShowToken((s) => !s)}
                >
                  {showToken ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
                </Button>
              </div>
              <p className="text-muted-foreground text-xs">
                Create it in LLM Hub under Settings, Keys, with the
                extension.connect permission.
              </p>
            </div>

            <div className="flex items-center gap-3 pt-1">
              <Button type="submit">Save</Button>
              {status && (
                <span
                  className={
                    status.isError
                      ? "text-destructive text-xs font-medium"
                      : "text-muted-foreground text-xs font-medium"
                  }
                >
                  {status.text}
                </span>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
