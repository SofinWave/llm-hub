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
              <Label htmlFor="proxyUrl">Proxy URL</Label>
              <Input
                id="proxyUrl"
                placeholder={DEFAULT_PROXY_URL}
                value={proxyUrl}
                onChange={(e) => setProxyUrl(e.target.value)}
              />
              <p className="text-muted-foreground text-xs">
                The LLM Hub address: 8787 for the real service, 8788 for the dev
                stack.
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="token">Bridge token</Label>
              <Input
                id="token"
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
              <p className="text-muted-foreground text-xs">
                Copy it from the &ldquo;Muse video&rdquo; page of the LLM Hub
                web UI.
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
