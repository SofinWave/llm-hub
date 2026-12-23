import { cn } from "@/lib/utils";

// `<kind>.svg` keeps its own colors; `<kind>.mono.svg` is a single-color shape
// painted in the text color, so it stays visible in both themes.
const files = import.meta.glob<string>("../assets/provider-logos/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});

const logoUrl = (file: string) => files[`../assets/provider-logos/${file}.svg`];

type ProviderLogoProps = {
  kind: string;
  /** Its first letter stands in when the kind has no logo. */
  label: string;
  className?: string;
};

/** Decorative provider logo; always shown next to the provider's name. */
export function ProviderLogo({ kind, label, className }: ProviderLogoProps) {
  const size = cn("size-4 shrink-0", className);

  const color = logoUrl(kind);
  if (color) return <img src={color} alt="" className={size} />;

  const mono = logoUrl(`${kind}.mono`);
  if (mono) {
    const mask = `url("${mono}") center / contain no-repeat`;
    return (
      <span
        aria-hidden
        data-logo={kind}
        className={cn(size, "inline-block bg-current")}
        style={{ mask }}
      />
    );
  }

  return (
    <span
      aria-hidden
      className={cn(
        size,
        "inline-flex items-center justify-center rounded-sm bg-muted font-semibold text-[10px] text-muted-foreground",
      )}
    >
      {label.charAt(0).toUpperCase()}
    </span>
  );
}
