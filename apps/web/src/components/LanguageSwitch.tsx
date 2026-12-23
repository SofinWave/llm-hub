import { Languages } from "lucide-react";
import { Button } from "@/components/ui/button";
import { type Language, language, switchLanguage } from "@/i18n";

/** The other language, named in itself so its readers recognise it. */
const OTHER: { code: Language; name: string } =
  language === "vi"
    ? { code: "en", name: "English" }
    : { code: "vi", name: "Tiếng Việt" };

export function LanguageSwitch() {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      lang={OTHER.code}
      onClick={() => switchLanguage(OTHER.code)}
    >
      <Languages aria-hidden />
      {OTHER.name}
    </Button>
  );
}
