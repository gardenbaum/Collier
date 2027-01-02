use super::*;
use tempfile::TempDir;

async fn skip_if_no_bd() -> bool {
    if bd_binary().await.is_err() {
        eprintln!("SKIP: bd not found");
        true
    } else {
        false
    }
}

/// An environment that knows nothing but what a test gives it.
fn hermetic_env() -> LookupEnv {
    LookupEnv {
        override_path: None,
        preference: None,
        path: None,
        home: None,
        shell: None,
        local_app_data: None,
        app_data: None,
        hermetic: true,
    }
}

async fn resolve_path(env: &LookupEnv, cwd: Option<&Path>) -> Option<PathBuf> {
    let config = cwd.and_then(|c| find_mise_config(c, env.home.as_deref()));
    resolve(env, cwd, config.as_deref(), &mut Trace::default())
        .await
        .map(|l| l.path)
}

#[cfg(unix)]
fn write_script(path: &Path, body: &str) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::create_dir_all(path.parent().expect("parent")).expect("mkdir");
    std::fs::write(path, format!("#!/bin/sh\n{body}\n")).expect("write script");
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).expect("chmod");
}

/// Regression: a Finder/Dock launch on macOS only sees launchd's
/// PATH, and `bd` must still be found (it lives in Homebrew,
/// `~/.local/bin`, … — never in `/usr/bin`).
#[tokio::test]
async fn test_resolves_bd_with_gui_launch_path() {
    if skip_if_no_bd().await {
        return;
    }
    let env = LookupEnv {
        path: Some("/usr/bin:/bin:/usr/sbin:/sbin".into()),
        ..LookupEnv::from_process()
    };
    let resolved = resolve_path(&env, None).await.expect("bd resolved");
    assert!(
        resolved.is_absolute(),
        "expected absolute path, got {resolved:?}"
    );
    assert!(
        resolved.is_file(),
        "resolved path is not a file: {resolved:?}"
    );
}

#[tokio::test]
async fn test_override_wins_over_path() {
    let tmp = TempDir::new().expect("create tempdir");
    let custom = tmp.path().join("my-bd");
    std::fs::write(&custom, "").expect("write fake bd");
    let env = LookupEnv {
        override_path: Some(custom.clone()),
        ..LookupEnv::from_process()
    };
    assert_eq!(resolve_path(&env, None).await, Some(custom));
}

#[tokio::test]
async fn test_preference_wins_and_expands_home() {
    let tmp = TempDir::new().expect("create tempdir");
    let custom = tmp.path().join("my-bd");
    std::fs::write(&custom, "").expect("write fake bd");
    let env = LookupEnv {
        override_path: None,
        preference: Some(PathBuf::from("~/my-bd")),
        home: Some(tmp.path().to_path_buf()),
        ..LookupEnv::from_process()
    };
    assert_eq!(resolve_path(&env, None).await, Some(custom));
}

/// A stale preference (bd moved or uninstalled) must not block a
/// working install that auto-detection can still find, and the
/// diagnosis names it.
#[cfg(unix)]
#[tokio::test]
async fn test_missing_preference_falls_back_to_auto_detection() {
    let tmp = TempDir::new().expect("create tempdir");
    let bin = tmp.path().join("bin");
    let on_path = bin.join("bd");
    write_script(&on_path, "exit 0");
    let gone = tmp.path().join("gone/bd");
    let env = LookupEnv {
        preference: Some(gone.clone()),
        path: Some(bin.into_os_string()),
        ..hermetic_env()
    };
    let mut trace = Trace::default();
    let launch = resolve(&env, None, None, &mut trace)
        .await
        .expect("found on PATH");
    assert_eq!(launch.path, on_path);
    assert_eq!(launch.source, BdSource::Path);
    assert_eq!(
        trace.problems,
        vec![BdProblem::PreferenceMissing {
            path: gone.display().to_string()
        }]
    );
}

/// Nothing anywhere: `None`, and every place searched is listed.
#[tokio::test]
async fn test_nothing_found_lists_searched_places() {
    let tmp = TempDir::new().expect("create tempdir");
    let env = LookupEnv {
        path: Some(tmp.path().join("empty").into_os_string()),
        home: Some(tmp.path().to_path_buf()),
        ..hermetic_env()
    };
    let mut trace = Trace::default();
    let launch = resolve(&env, None, None, &mut trace).await;
    // A machine-wide install (/usr/local/bin) would still be found.
    if launch.is_some() {
        eprintln!("SKIP: bd installed machine-wide");
        return;
    }
    assert!(trace.searched.iter().any(|s| s.source == BdSource::Path));
    assert!(trace
        .searched
        .iter()
        .any(|s| s.source == BdSource::WellKnown && s.detail.contains(".local")));
}

#[test]
fn test_find_mise_config_takes_nearest_and_stops_at_home() {
    let tmp = TempDir::new().expect("create tempdir");
    let home = tmp.path().join("home");
    let project = home.join("code/app");
    let sub = project.join("src/deep");
    std::fs::create_dir_all(&sub).expect("mkdir");
    // mise's global config in the home directory is not a project's.
    std::fs::create_dir_all(home.join(".config/mise")).expect("mkdir");
    std::fs::write(home.join(".config/mise/config.toml"), "").expect("write");
    assert_eq!(find_mise_config(&sub, Some(&home)), None);

    std::fs::write(project.join("mise.toml"), "[tools]\n").expect("write");
    assert_eq!(
        find_mise_config(&sub, Some(&home)),
        Some(project.join("mise.toml"))
    );
}

/// Opening a cloned project must not run a `bd` it brought along.
#[cfg(unix)]
#[tokio::test]
async fn test_bd_inside_the_project_is_never_picked() {
    let tmp = TempDir::new().expect("create tempdir");
    let project = tmp.path().join("app");
    write_script(&project.join("node_modules/.bin/bd"), "exit 0");
    write_script(&project.join("bd"), "exit 0");
    let bin = tmp.path().join("bin");
    write_script(&bin.join("bd"), "exit 0");
    let env = LookupEnv {
        path: Some(bin.clone().into_os_string()),
        ..hermetic_env()
    };
    assert_eq!(
        resolve_path(&env, Some(&project)).await,
        Some(bin.join("bd"))
    );
}

/// A mise shim fails in folders that do not activate the tool, so the
/// next `bd` on PATH is taken.
#[cfg(unix)]
#[tokio::test]
async fn test_mise_shim_is_skipped() {
    let tmp = TempDir::new().expect("create tempdir");
    let shims = tmp.path().join("share/mise/shims");
    write_script(&shims.join("bd"), "exit 1");
    let bin = tmp.path().join("bin");
    write_script(&bin.join("bd"), "exit 0");
    let env = LookupEnv {
        path: Some(std::env::join_paths([&shims, &bin]).expect("join")),
        ..hermetic_env()
    };
    assert_eq!(resolve_path(&env, None).await, Some(bin.join("bd")));
}

/// The setting may name the folder that holds `bd`.
#[cfg(unix)]
#[tokio::test]
async fn test_preference_may_be_a_folder() {
    let tmp = TempDir::new().expect("create tempdir");
    write_script(&tmp.path().join("bd"), "exit 0");
    let env = LookupEnv {
        preference: Some(tmp.path().to_path_buf()),
        ..hermetic_env()
    };
    assert_eq!(resolve_path(&env, None).await, Some(tmp.path().join("bd")));
}

#[test]
fn test_cached_launch_expires_with_its_config() {
    let tmp = TempDir::new().expect("create tempdir");
    let bd = tmp.path().join("bd");
    let config = tmp.path().join("mise.toml");
    std::fs::write(&bd, "").expect("write");
    std::fs::write(&config, "").expect("write");
    let cached = |expires| CachedLaunch {
        launch: BdLaunch {
            path: bd.clone(),
            env: Vec::new(),
            source: BdSource::ProjectMise,
        },
        config_modified: modified(&config),
        expires,
    };
    assert!(cached(None).is_valid(Some(&config)));
    assert!(!cached(Some(Instant::now())).is_valid(Some(&config)));
    let hit = cached(None);
    std::fs::File::options()
        .write(true)
        .open(&config)
        .and_then(|f| f.set_modified(SystemTime::UNIX_EPOCH))
        .expect("touch");
    assert!(!hit.is_valid(Some(&config)), "the config was edited");
    let hit = cached(None);
    std::fs::remove_file(&bd).expect("remove");
    assert!(!hit.is_valid(Some(&config)), "bd was uninstalled");
}

/// A fake `mise` answering `which`, `env` and `ls` like the real one.
#[cfg(unix)]
fn fake_mise(bin: &Path, which: &str, env_json: &str, ls_json: &str) {
    write_script(
        &bin.join("mise"),
        &format!(
            "case \"$1\" in\n\
             which) {which} ;;\n\
             env) echo '{env_json}' ;;\n\
             ls) echo '{ls_json}' ;;\n\
             esac"
        ),
    );
}

/// The reported case: beads is not installed globally, the project's
/// mise.toml provides it. Collier finds it with `mise which bd` and
/// passes mise's project environment to bd.
#[cfg(unix)]
#[tokio::test]
async fn test_project_mise_bd_found_with_its_environment() {
    let tmp = TempDir::new().expect("create tempdir");
    let project = tmp.path().join("app");
    std::fs::create_dir_all(&project).expect("mkdir");
    std::fs::write(
        project.join("mise.toml"),
        "[tools]\n\"github:gastownhall/beads\" = \"latest\"\n",
    )
    .expect("write");
    let mise_bd = tmp.path().join("mise/installs/beads/1.5.1/bd");
    write_script(&mise_bd, "echo 'bd version 1.5.1'");
    let bin = tmp.path().join("bin");
    fake_mise(
        &bin,
        &format!("echo {}", mise_bd.display()),
        r#"{"BEADS_EXAMPLE":"project","PATH":"/mise/tools/bin"}"#,
        "{}",
    );
    let env = LookupEnv {
        path: Some(bin.into_os_string()),
        ..hermetic_env()
    };
    let config = project.join("mise.toml");
    let launch = resolve(&env, Some(&project), Some(&config), &mut Trace::default())
        .await
        .expect("found through mise");
    assert_eq!(launch.path, mise_bd);
    assert_eq!(launch.source, BdSource::ProjectMise);
    assert_eq!(
        launch.env,
        vec![
            ("BEADS_EXAMPLE".to_owned(), "project".to_owned()),
            ("PATH".to_owned(), "/mise/tools/bin".to_owned()),
        ]
    );
}

#[cfg(unix)]
async fn mise_problem(config: &str, which: &str, ls_json: &str) -> Vec<BdProblem> {
    let tmp = TempDir::new().expect("create tempdir");
    let project = tmp.path().join("app");
    std::fs::create_dir_all(&project).expect("mkdir");
    std::fs::write(project.join("mise.toml"), config).expect("write");
    let bin = tmp.path().join("bin");
    fake_mise(&bin, which, "{}", ls_json);
    let env = LookupEnv {
        path: Some(bin.into_os_string()),
        ..hermetic_env()
    };
    let mut trace = Trace::default();
    let config = project.join("mise.toml");
    let launch = resolve(&env, Some(&project), Some(&config), &mut trace).await;
    // "No beads here" is only reported when nothing else serves.
    if launch.is_some() {
        assert!(!trace
            .problems
            .iter()
            .any(|p| matches!(p, BdProblem::MiseNoBeads { .. })));
        trace.problems.push(BdProblem::MiseNoBeads {
            config: String::new(),
        });
        trace.problems.truncate(1);
    }
    trace
        .problems
        .into_iter()
        .map(|p| match p {
            // The temp path differs per run.
            BdProblem::MiseToolNotInstalled { tool, .. } => BdProblem::MiseToolNotInstalled {
                config: String::new(),
                tool,
            },
            BdProblem::MiseNotTrusted { detail, .. } => BdProblem::MiseNotTrusted {
                config: String::new(),
                detail,
            },
            BdProblem::MiseNoBeads { .. } => BdProblem::MiseNoBeads {
                config: String::new(),
            },
            BdProblem::MiseFailed { detail, .. } => BdProblem::MiseFailed {
                config: String::new(),
                detail,
            },
            other => other,
        })
        .collect()
}

#[cfg(unix)]
#[tokio::test]
async fn test_project_mise_problems_are_explained() {
    let beads = "[tools]\n\"github:gastownhall/beads\" = \"1.5.1\"\n";
    let not_active =
        "echo 'mise ERROR bd is a mise bin however it is not currently active.' >&2; exit 1";

    // Listed but not installed: `mise install` is the fix.
    assert_eq!(
        mise_problem(
            beads,
            not_active,
            r#"{"github:gastownhall/beads":[{"requested_version":"1.5.1","installed":false}]}"#
        )
        .await,
        vec![BdProblem::MiseToolNotInstalled {
            config: String::new(),
            tool: "github:gastownhall/beads@1.5.1".to_owned()
        }]
    );

    // Untrusted config.
    assert_eq!(
        mise_problem(
            beads,
            "echo 'mise ERROR Config files in /x/mise.toml are not trusted.' >&2; exit 1",
            "{}"
        )
        .await,
        vec![BdProblem::MiseNotTrusted {
            config: String::new(),
            detail: "Config files in /x/mise.toml are not trusted.".to_owned()
        }]
    );

    // A mise config without beads.
    assert_eq!(
        mise_problem(
            "[tools]\nnode = \"22\"\n",
            "echo 'mise ERROR bd is not a mise bin.' >&2; exit 1",
            r#"{"node":[{"version":"22.0.0","installed":true}]}"#
        )
        .await,
        vec![BdProblem::MiseNoBeads {
            config: String::new()
        }]
    );

    // Anything else: mise's own first error line.
    assert_eq!(
        mise_problem(
            beads,
            "echo 'mise ERROR failed to parse mise.toml' >&2; echo 'mise ERROR Version: x' >&2; exit 1",
            r#"{"github:gastownhall/beads":[{"version":"1.5.1","installed":true}]}"#
        )
        .await,
        vec![BdProblem::MiseFailed {
            config: String::new(),
            detail: "failed to parse mise.toml".to_owned()
        }]
    );
}

/// A project mise config without any mise install is named, and a
/// global bd still serves the project.
#[cfg(unix)]
#[tokio::test]
async fn test_project_mise_without_mise_falls_back() {
    let tmp = TempDir::new().expect("create tempdir");
    let project = tmp.path().join("app");
    std::fs::create_dir_all(&project).expect("mkdir");
    std::fs::write(project.join("mise.toml"), "[tools]\nbeads = \"1\"\n").expect("write");
    let bin = tmp.path().join("bin");
    write_script(&bin.join("bd"), "exit 0");
    let env = LookupEnv {
        path: Some(bin.clone().into_os_string()),
        home: Some(tmp.path().join("nohome")),
        ..hermetic_env()
    };
    let mut trace = Trace::default();
    let config = project.join("mise.toml");
    let launch = resolve(&env, Some(&project), Some(&config), &mut trace).await;
    // A machine-wide mise (e.g. /usr/local/bin) answers instead.
    if trace.problems.is_empty() {
        eprintln!("SKIP: mise installed machine-wide");
        return;
    }
    assert_eq!(launch.map(|l| l.path), Some(bin.join("bd")));
    assert_eq!(
        trace.problems,
        vec![BdProblem::MiseMissing {
            config: project.join("mise.toml").display().to_string()
        }]
    );
}

#[test]
fn test_parse_mise_ls_and_env() {
    assert_eq!(
        parse_mise_ls(
            r#"{"node":[{"version":"22"}],"aqua:gastownhall/beads":[{"version":"1.5.1","installed":true}]}"#
        ),
        Some(("aqua:gastownhall/beads@1.5.1".to_owned(), true))
    );
    assert_eq!(
        parse_mise_ls(r#"{"npm:@beads/bd":[{"requested_version":"latest","installed":false}]}"#),
        Some(("npm:@beads/bd@latest".to_owned(), false))
    );
    assert_eq!(parse_mise_ls(r#"{"node":[]}"#), None);
    assert_eq!(parse_mise_ls("not json"), None);
    assert_eq!(
        parse_mise_env(r#"{"B":"2","A":"1","N":3}"#),
        Some(vec![
            ("A".to_owned(), "1".to_owned()),
            ("B".to_owned(), "2".to_owned())
        ])
    );
}

#[test]
fn test_first_error_line_strips_mise_prefix() {
    assert_eq!(
        first_error_line("mise ERROR boom\nmise ERROR Version: 1\nmise ERROR Run with --verbose"),
        "boom"
    );
    assert_eq!(first_error_line("plain text\nmore"), "plain text");
    assert_eq!(first_error_line(""), "");
}

#[test]
fn test_parse_reg_query_and_expand() {
    let stdout = "\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\go\\bin;C:\\Tools\r\n\r\n";
    assert_eq!(
        parse_reg_query(stdout).as_deref(),
        Some("%USERPROFILE%\\go\\bin;C:\\Tools")
    );
    assert_eq!(
        parse_reg_query("    PATH    REG_SZ    C:\\A").as_deref(),
        Some("C:\\A")
    );
    assert_eq!(parse_reg_query("    Other    REG_SZ    x"), None);
    let lookup = |name: &str| (name == "USERPROFILE").then(|| "C:\\Users\\me".to_owned());
    assert_eq!(
        expand_windows_vars("%USERPROFILE%\\go\\bin;%NOPE%;50%", lookup),
        "C:\\Users\\me\\go\\bin;%NOPE%;50%"
    );
}

#[test]
fn test_well_known_locations_cover_windows_installers() {
    let env = LookupEnv {
        home: Some(PathBuf::from("/home/u")),
        local_app_data: Some(PathBuf::from("/lad")),
        app_data: Some(PathBuf::from("/ad")),
        ..hermetic_env()
    };
    let dirs: Vec<PathBuf> = well_known_locations(&env)
        .into_iter()
        .filter_map(|p| p.parent().map(Path::to_path_buf))
        .collect();
    for expected in [
        PathBuf::from("/lad/Programs/bd"),
        PathBuf::from("/lad/Microsoft/WinGet/Links"),
        PathBuf::from("/ad/npm"),
        PathBuf::from("/home/u/go/bin"),
        PathBuf::from("/home/u/.volta/bin"),
    ] {
        assert!(dirs.contains(&expected), "missing {expected:?}");
    }
}

#[cfg(unix)]
#[test]
fn test_parse_shell_probe_skips_rc_file_noise() {
    let tmp = TempDir::new().expect("create tempdir");
    let bd = tmp.path().join("bd");
    std::fs::write(&bd, "").expect("write fake bd");
    let stdout = format!(
        "Welcome back!\n/usr/bin/true\n{SHELL_PROBE_MARKER}\n{}\n",
        bd.display()
    );
    assert_eq!(parse_shell_probe(&stdout), Some(bd));
}

#[cfg(unix)]
#[test]
fn test_parse_shell_probe_rejects_alias_and_missing() {
    let alias = format!("{SHELL_PROBE_MARKER}\nalias bd='bd --sandbox'\n");
    assert_eq!(parse_shell_probe(&alias), None);
    let missing = format!("{SHELL_PROBE_MARKER}\n");
    assert_eq!(parse_shell_probe(&missing), None);
    assert_eq!(parse_shell_probe("/usr/bin/true\n"), None);
}
