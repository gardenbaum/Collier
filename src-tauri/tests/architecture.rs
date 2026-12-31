//! Architecture rule (Native-02 D2): the core under `src/beads/` runs
//! without a Tauri app. A Tauri state or handle may appear there only
//! in the signature of a `#[tauri::command]` function (a thin shell
//! over a plain function) and where `AppHandle` implements the
//! watcher's `EventSink`. See `docs/developer/rust-architecture.md`.

use std::path::{Path, PathBuf};

/// What ties code to a running Tauri app.
const TAURI_TYPES: [&str; 5] = [
    "tauri::State",
    "AppHandle",
    "tauri::Window",
    "tauri::Manager",
    "tauri::Emitter",
];

/// Files that connect the core to Tauri on purpose.
const BRIDGES: [&str; 2] = [
    // `impl EventSink for AppHandle`: how batches leave Rust.
    "watcher/refresher.rs",
    // Builds the watcher for the app and holds it as managed state.
    "watcher/mod.rs",
];

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).expect("read dir") {
        let path = entry.expect("dir entry").path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            out.push(path);
        }
    }
}

fn is_comment(line: &str) -> bool {
    line.trim_start().starts_with("//")
}

/// Whether line `at` lies in the parameter list of a function that
/// carries `#[tauri::command]`.
fn in_command_signature(lines: &[&str], at: usize) -> bool {
    // The signature starts at the nearest `fn` above (or on) the line.
    let Some(start) = (0..=at).rev().find(|&i| {
        let line = lines[i].trim_start();
        !is_comment(line) && (line.contains("fn ") && line.contains('('))
    }) else {
        return false;
    };
    // ... and has not ended (its body not begun) before the line.
    if lines[start..at]
        .iter()
        .any(|line| line.trim_end().ends_with('{'))
    {
        return false;
    }
    // Attributes and doc comments sit directly above the `fn`.
    lines[..start]
        .iter()
        .rev()
        .take_while(|line| {
            let line = line.trim_start();
            line.starts_with("#[") || line.starts_with("///")
        })
        .any(|line| line.trim_start().starts_with("#[tauri::command]"))
}

#[test]
fn the_core_sees_tauri_only_in_command_signatures() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/beads");
    let mut files = Vec::new();
    rust_files(&root, &mut files);
    assert!(files.len() > 20, "found the core: {} files", files.len());

    let mut offences = Vec::new();
    for file in &files {
        let name = file
            .strip_prefix(&root)
            .expect("under the core")
            .to_string_lossy()
            .replace('\\', "/");
        if BRIDGES.contains(&name.as_str()) {
            continue;
        }
        let text = std::fs::read_to_string(file).expect("read source");
        let lines: Vec<&str> = text.lines().collect();
        for (i, line) in lines.iter().enumerate() {
            if is_comment(line) || !TAURI_TYPES.iter().any(|ty| line.contains(ty)) {
                continue;
            }
            if !in_command_signature(&lines, i) {
                offences.push(format!("{name}:{}: {}", i + 1, line.trim()));
            }
        }
    }
    assert!(
        offences.is_empty(),
        "Tauri types in the core outside a command signature \
         (see docs/developer/rust-architecture.md):\n{}",
        offences.join("\n")
    );
}

#[test]
fn the_rule_tells_a_command_signature_from_other_code() {
    let command = [
        "/// Docs.",
        "#[tauri::command]",
        "pub async fn bd_thing(",
        "    state: tauri::State<'_, Watcher>,",
        ") -> u32 {",
        "    helper(state.inner())",
        "}",
        "",
        "fn helper(state: tauri::State<'_, Watcher>) -> u32 {",
        "    let handle: tauri::AppHandle = todo!();",
        "}",
    ];
    assert!(in_command_signature(&command, 3), "a command parameter");
    assert!(!in_command_signature(&command, 8), "a plain function");
    assert!(!in_command_signature(&command, 9), "a function body");
}

/// What reading or parsing issues from bd looks like in code.
const ISSUE_READS: [&str; 4] = [
    "extract_issues(",
    "FULL_LIST_ARGV",
    "Vec<Issue>>>(",
    "Vec<Issue> = extract_list",
];

/// Files that read issues from bd on purpose: the adapter, the
/// envelope helpers it is built on and the `bd serve` source.
const ADAPTER: [&str; 3] = ["adapter.rs", "envelope.rs", "serve.rs"];

/// The production part of a source file: everything before its
/// `#[cfg(test)]` module.
fn production(text: &str) -> &str {
    text.find("#[cfg(test)]").map_or(text, |at| &text[..at])
}

/// Architecture rule (Tempo-01 package 1): issues come from bd through
/// the Beads adapter (`src/beads/adapter.rs`) only, so a second source
/// (`bd serve`) can stand beside the CLI without touching callers.
#[test]
fn issues_are_read_through_the_adapter_only() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/beads");
    let mut files = Vec::new();
    rust_files(&root, &mut files);

    let mut offences = Vec::new();
    for file in &files {
        let name = file
            .strip_prefix(&root)
            .expect("under the core")
            .to_string_lossy()
            .replace('\\', "/");
        if ADAPTER.contains(&name.as_str()) {
            continue;
        }
        let text = std::fs::read_to_string(file).expect("read source");
        for (i, line) in production(&text).lines().enumerate() {
            if !is_comment(line) && ISSUE_READS.iter().any(|read| line.contains(read)) {
                offences.push(format!("{name}:{}: {}", i + 1, line.trim()));
            }
        }
    }
    assert!(
        offences.is_empty(),
        "issue reads outside the Beads adapter \
         (see docs/developer/rust-architecture.md):\n{}",
        offences.join("\n")
    );
}

#[test]
fn the_production_part_ends_at_the_test_module() {
    let text = "fn a() {}\n#[cfg(test)]\nmod tests { fn b() { extract_issues(x) } }";
    assert_eq!(production(text), "fn a() {}\n");
    assert_eq!(production("fn a() {}"), "fn a() {}");
}
