import { Monitor, Moon, Sun } from "lucide-react";
import { type Choice, ChoiceGroup } from "@/components/common/ChoiceGroup";
import { SectionCard } from "@/components/SectionCard";
import { type Language, language, switchLanguage, t } from "@/i18n";
import { setTheme, type Theme, useTheme } from "@/lib/theme";

const THEME_OPTIONS: Choice<Theme>[] = [
  { value: "system", label: t("System"), icon: <Monitor aria-hidden /> },
  { value: "light", label: t("Light"), icon: <Sun aria-hidden /> },
  { value: "dark", label: t("Dark"), icon: <Moon aria-hidden /> },
];

/** Each language is named in itself so its readers recognise it. */
const LANGUAGE_OPTIONS: Choice<Language>[] = [
  { value: "en", label: "English", lang: "en" },
  { value: "vi", label: "Tiếng Việt", lang: "vi" },
];

export function ThemeCard() {
  const theme = useTheme();
  return (
    <SectionCard
      title={t("Theme")}
      description={t("System follows your device's light or dark setting.")}
    >
      <ChoiceGroup
        label={t("Theme")}
        options={THEME_OPTIONS}
        value={theme}
        onChange={setTheme}
      />
    </SectionCard>
  );
}

export function LanguageCard() {
  return (
    <SectionCard
      title={t("Language")}
      description={t("Changing the language reloads the page.")}
    >
      <ChoiceGroup
        label={t("Language")}
        options={LANGUAGE_OPTIONS}
        value={language}
        onChange={switchLanguage}
      />
    </SectionCard>
  );
}
