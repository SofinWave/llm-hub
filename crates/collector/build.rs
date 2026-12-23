//! Embeds the UI built by `bun run build:collector` in apps/web. Without a
//! build (a plain `cargo build` needs no bun) a page saying so takes its place.

use std::path::Path;

const FILES: [&str; 3] = ["collector.html", "app.js", "app.css"];
const NOT_BUILT: &str = "<!doctype html><title>llm-hub-collector</title>\
<p>This binary was built without its UI. Run <code>bun run build:collector</code> in \
<code>apps/web</code>, then build the collector again.</p>";

fn main() {
    let dist = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../apps/web/dist-collector");
    let out = std::env::var("OUT_DIR").expect("cargo sets OUT_DIR");
    let built = FILES.iter().all(|f| dist.join(f).is_file());
    // Releases set this, so they cannot ship the placeholder.
    println!("cargo:rerun-if-env-changed=LLM_HUB_REQUIRE_UI");
    assert!(
        built || std::env::var_os("LLM_HUB_REQUIRE_UI").is_none(),
        "{} has no UI build",
        dist.display()
    );
    for file in FILES {
        println!("cargo:rerun-if-changed={}", dist.join(file).display());
        let body = match (built, file) {
            (true, _) => std::fs::read(dist.join(file)).expect("read the UI build"),
            (false, "collector.html") => NOT_BUILT.into(),
            (false, _) => Vec::new(),
        };
        std::fs::write(Path::new(&out).join(file), body).expect("write to OUT_DIR");
    }
}
