import { LogIn } from "lucide-react";
import { type ComponentType, useState } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { type CredentialPayload, credentialLabel } from "./accountModel";
import { MuseLoginDialog } from "./MuseLoginDialog";
import {
  AnthropicOAuthDialog,
  type LoginDialogProps,
  OpenAiOAuthDialog,
} from "./OAuthDialog";

type SignInActionProps = {
  credential: CredentialPayload;
  /** `CredentialKindInfo.login_flow`: `anthropic_oauth`, `openai_oauth` or `muse_device`. */
  loginFlow: string;
};

/** The auth type each flow stores on the credential when it succeeds. */
const STORED_AUTH: Record<string, string> = {
  anthropic_oauth: "anthropic_oauth",
  openai_oauth: "openai_oauth",
  muse_device: "bearer",
};

const AUTH_NAMES: Record<string, string> = {
  api_key: t("API key auth"),
  bearer: t("bearer token auth"),
  anthropic_oauth: t("Anthropic OAuth auth"),
  openai_oauth: t("OpenAI OAuth auth"),
};

/**
 * Name of the auth a successful sign-in overwrites, or undefined when
 * it stores the same type.
 */
function replacedAuth(credential: CredentialPayload, loginFlow: string) {
  const current = credential.auth.type;
  if (current === STORED_AUTH[loginFlow]) {
    return undefined;
  }
  return AUTH_NAMES[current] ?? current;
}

const dialogs: Record<string, ComponentType<LoginDialogProps>> = {
  anthropic_oauth: AnthropicOAuthDialog,
  openai_oauth: OpenAiOAuthDialog,
  muse_device: MuseLoginDialog,
};

/** "Sign in" button; opens the dialog for the kind's `login_flow`. */
export function SignInAction({ credential, loginFlow }: SignInActionProps) {
  const [open, setOpen] = useState(false);
  const LoginDialog = dialogs[loginFlow];
  if (!LoginDialog) return null;
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        aria-label={t("Sign in {name}", { name: credentialLabel(credential) })}
        onClick={() => setOpen(true)}
      >
        <LogIn aria-hidden />
        {t("Sign in")}
      </Button>
      {open && (
        <LoginDialog
          credentialName={credential.name}
          label={credentialLabel(credential)}
          replacesAuth={replacedAuth(credential, loginFlow)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
