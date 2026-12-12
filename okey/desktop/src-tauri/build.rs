use std::fs;
use std::path::{Path, PathBuf};

const SHARED_MODULES: &[&str] = &[
    "game.js",
    "policy.js",
    "solver.js",
    "potential.js",
    "rollout.js",
    "endgame.js",
];

fn copy_file(source: &Path, destination: &Path) {
    println!("cargo:rerun-if-changed={}", source.display());
    fs::copy(source, destination).unwrap_or_else(|error| {
        panic!(
            "failed to copy desktop asset {} to {}: {error}",
            source.display(),
            destination.display()
        )
    });
}

fn main() {
    let manifest_dir = PathBuf::from(
        std::env::var_os("CARGO_MANIFEST_DIR").expect("Cargo sets CARGO_MANIFEST_DIR"),
    );
    let desktop_dir = manifest_dir.parent().expect("desktop project directory");
    let okey_dir = desktop_dir.parent().expect("Okey source directory");
    let dist_dir = desktop_dir.join("dist");
    let app_dir = dist_dir.join("desktop").join("ui");

    fs::create_dir_all(&app_dir).expect("create generated desktop asset directory");

    for filename in ["index.html", "app.js", "recognition.js", "styles.css", "card-atlas.png"] {
        copy_file(
            &desktop_dir.join("ui").join(filename),
            &app_dir.join(filename),
        );
    }

    for filename in SHARED_MODULES {
        copy_file(&okey_dir.join(filename), &dist_dir.join(filename));
    }

    tauri_build::build();
}
