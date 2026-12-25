import { useConfig } from "@/api/queries";
import { useCan } from "@/auth/session";

/**
 * Turns a credential's name into what to show for it: its display name when it
 * has one. The name itself for a deleted credential, or for a user who may not
 * see credentials.
 */
export function useCredentialLabel(): (name: string) => string {
  const { data } = useConfig(useCan("credentials.read"));
  return (name) =>
    data?.credentials?.find((c) => c.name === name)?.display_name || name;
}
