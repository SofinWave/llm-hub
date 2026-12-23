# Provider catalog

## Why

Add credentials for many more providers, with LiteLLM-like breadth, without
writing an adapter for each one.

## Approaches

1. **Catalog plus `custom` (chosen).** Providers that speak the OpenAI format
   are data: slug, label, URL, wire tweaks. One shared adapter serves them all.
2. **`custom` only.** Least work, but users look up every URL and quirk.
3. **One enum variant per provider.** Tightest control, but dozens of providers
   would swell every `match` on the kind.

## Design

- `crates/hub/src/provider_catalog.json` is compiled into the hub. It is not
  fetched at runtime: a changed URL would send stored API keys elsewhere.
- `ProviderKind::Compatible(&CatalogEntry)` holds an entry. The stored and wire
  value of `kind` stays a plain string (`"groq"`), so there is no migration and
  no API shape change.
- `GET /admin/credential-kinds` lists the built-in kinds, then the catalog. The
  web UI picks from it with a searchable list.
- Costs are looked up as `<slug>/<model>` first, then as the bare model name.
- The nine existing kinds keep their behavior.

## Out of scope

Bedrock, Vertex and Azure (own auth or URL scheme), account balance and quota
for catalog providers, per-target thinking levels, editing them in hub-tui.

## Rules

- Never rename or remove a released slug: credentials store it as their kind.
- Check a URL against the vendor before adding it. Left out of the first batch:
  Hyperbolic (listed URL retired), Lambda (no response), GitHub Models and
  OVHcloud (an unauthenticated probe could not confirm the path).

## Logos in the web UI

`apps/web/src/assets/provider-logos/` holds one SVG per kind, copied from
LobeHub's icon set (MIT, `LICENSE` alongside) so nothing is fetched at runtime.
`<kind>.svg` keeps its colors; `<kind>.mono.svg` is painted in the text color
(use it when the color version is hard to see on a dark background). A kind
without a file shows its first letter.
