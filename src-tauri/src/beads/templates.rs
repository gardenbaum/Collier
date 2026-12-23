//! Templates (wave «Sicherheitsnetz und Vorlagen», package 3): bd's
//! formulas and molecules.
//!
//! A formula (`.beads/formulas/<name>.formula.json`, or the user's
//! `~/.beads/formulas/`) describes an epic with fixed steps,
//! dependencies and `{{variables}}`. `bd mol pour` turns it into real
//! issues; `bd mol distill` writes a formula from an existing epic.
//! The poured root epic is titled after the formula, so Collier
//! renames it when the user gives a title.

use crate::beads::{runner, BdError, BdResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FormulaSummary {
    pub name: String,
    pub description: String,
    /// workflow, expansion or aspect; only workflows can be poured.
    pub kind: String,
    /// File the formula was read from.
    pub source: String,
    pub steps: u32,
    pub vars: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FormulaVar {
    pub name: String,
    pub description: String,
    pub default: Option<String>,
    pub required: bool,
    /// Allowed values; empty means free text.
    pub options: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FormulaStep {
    pub id: String,
    pub title: String,
    pub issue_type: String,
    pub priority: Option<u8>,
    pub depends_on: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FormulaDetail {
    pub name: String,
    pub description: String,
    pub vars: Vec<FormulaVar>,
    pub steps: Vec<FormulaStep>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PourOutcome {
    pub root_id: String,
    pub created: u32,
    /// False when a title was asked for but the rename failed; the
    /// issues exist anyway, so the UI must not offer to pour again.
    pub renamed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DistillOutcome {
    pub name: String,
    pub path: String,
    pub steps: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct VarValue {
    pub name: String,
    pub value: String,
}

fn data(value: &Value) -> &Value {
    value.get("data").unwrap_or(value)
}

fn string(value: &Value) -> String {
    value.as_str().unwrap_or_default().to_owned()
}

fn count(value: &Value) -> u32 {
    value
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(0)
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// Names bd accepts and that can't be read as a flag.
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn require_name(name: &str, what: &str) -> BdResult<()> {
    if valid_name(name) {
        Ok(())
    } else {
        Err(BdError::InvalidInput {
            message: format!("{what} may only contain letters, digits, '-', '_' and '.'"),
        })
    }
}

fn parse_list(value: &Value) -> Vec<FormulaSummary> {
    data(value)
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|f| {
                    Some(FormulaSummary {
                        name: f["name"].as_str()?.to_owned(),
                        description: string(&f["description"]),
                        kind: f["type"].as_str().unwrap_or("workflow").to_owned(),
                        source: string(&f["source"]),
                        steps: count(&f["steps"]),
                        vars: count(&f["vars"]),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_detail(value: &Value) -> FormulaDetail {
    let d = data(value);
    let mut vars: Vec<FormulaVar> = d["vars"]
        .as_object()
        .map(|vars| {
            vars.iter()
                .map(|(name, def)| FormulaVar {
                    name: name.clone(),
                    description: string(&def["description"]),
                    default: def["default"].as_str().map(str::to_owned),
                    required: def["required"].as_bool().unwrap_or(false),
                    options: strings(&def["enum"]),
                })
                .collect()
        })
        .unwrap_or_default();
    vars.sort_by(|a, b| b.required.cmp(&a.required).then(a.name.cmp(&b.name)));
    let steps = d["steps"]
        .as_array()
        .map(|steps| {
            steps
                .iter()
                .filter_map(|s| {
                    Some(FormulaStep {
                        id: s["id"].as_str()?.to_owned(),
                        title: string(&s["title"]),
                        issue_type: s["type"].as_str().unwrap_or("task").to_owned(),
                        priority: s["priority"].as_u64().and_then(|p| u8::try_from(p).ok()),
                        depends_on: strings(&s["depends_on"]),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    FormulaDetail {
        name: string(&d["formula"]),
        description: string(&d["description"]),
        vars,
        steps,
    }
}

fn parse_pour(value: &Value) -> BdResult<PourOutcome> {
    let d = data(value);
    match d["new_epic_id"].as_str() {
        Some(id) if !id.is_empty() => Ok(PourOutcome {
            root_id: id.to_owned(),
            created: count(&d["created"]),
            renamed: true,
        }),
        _ => Err(BdError::ParseError {
            message: format!("bd mol pour: no new_epic_id in {value}"),
        }),
    }
}

fn parse_distill(value: &Value) -> BdResult<DistillOutcome> {
    let d = data(value);
    match d["formula_name"].as_str() {
        Some(name) => Ok(DistillOutcome {
            name: name.to_owned(),
            path: string(&d["formula_path"]),
            steps: count(&d["steps"]),
        }),
        None => Err(BdError::ParseError {
            message: format!("bd mol distill: no formula_name in {value}"),
        }),
    }
}

fn pour_args(name: &str, vars: &[VarValue], assignee: Option<&str>) -> BdResult<Vec<String>> {
    require_name(name, "template name")?;
    let mut args = vec!["mol".to_owned(), "pour".to_owned(), name.to_owned()];
    for var in vars {
        require_name(&var.name, "variable name")?;
        args.push("--var".into());
        args.push(format!("{}={}", var.name, var.value));
    }
    if let Some(who) = assignee.filter(|a| !a.trim().is_empty()) {
        args.push("--assignee".into());
        args.push(who.trim().to_owned());
    }
    args.push("--json".into());
    Ok(args)
}

async fn list(cwd: &std::path::Path) -> BdResult<Vec<FormulaSummary>> {
    let value = runner::run_bd_json(&["formula", "list", "--json"], cwd).await?;
    Ok(parse_list(&value))
}

/// `bd formula list --json`: every formula on bd's search paths.
#[tauri::command]
pub async fn bd_formulas(cwd: String) -> BdResult<Vec<FormulaSummary>> {
    list(&PathBuf::from(cwd)).await
}

/// `bd formula show <name> --json`: variables and steps.
#[tauri::command]
pub async fn bd_formula(cwd: String, name: String) -> BdResult<FormulaDetail> {
    require_name(&name, "template name")?;
    let value =
        runner::run_bd_json(&["formula", "show", &name, "--json"], &PathBuf::from(cwd)).await?;
    Ok(parse_detail(&value))
}

/// `bd mol pour`: creates the epic and its steps as issues. With a
/// `title`, the root epic is renamed afterwards (bd names it after the
/// formula).
#[tauri::command]
pub async fn bd_pour(
    cwd: String,
    name: String,
    vars: Vec<VarValue>,
    title: Option<String>,
    assignee: Option<String>,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<PourOutcome> {
    let path = PathBuf::from(&cwd);
    let args = pour_args(&name, &vars, assignee.as_deref())?;
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let output = runner::run_bd_locked(&write_lock, &refs, &path).await?;
    let parsed = match output {
        runner::BdOutput::Json { value } => parse_pour(&value),
        runner::BdOutput::Text { value } => Err(BdError::ParseError {
            message: format!("bd mol pour: expected JSON, got {value}"),
        }),
    };
    let mut outcome = runner::settle_write(&path, parsed)?;
    if let Some(title) = title.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty()) {
        // The issues exist now: a failed rename must not read as a
        // failed pour, or the user pours a second set.
        if let Err(e) = runner::run_bd_locked(
            &write_lock,
            &["update", &outcome.root_id, "--title", &title, "--json"],
            &path,
        )
        .await
        {
            log::warn!("renaming poured epic {} failed: {e:?}", outcome.root_id);
            outcome.renamed = false;
        }
    }
    Ok(outcome)
}

/// `bd mol distill <epic> <name>`: saves an epic and its children as a
/// formula in the project's `.beads/formulas/`. Refuses a name that
/// already exists, because bd would overwrite that file.
#[tauri::command]
pub async fn bd_distill(cwd: String, epic_id: String, name: String) -> BdResult<DistillOutcome> {
    let path = PathBuf::from(&cwd);
    require_name(&name, "template name")?;
    if epic_id.trim().is_empty() || epic_id.starts_with('-') {
        return Err(BdError::InvalidInput {
            message: "enter the ID of an epic".into(),
        });
    }
    if list(&path).await?.iter().any(|f| f.name == name) {
        return Err(BdError::InvalidInput {
            message: format!("a template named {name} already exists"),
        });
    }
    let value =
        runner::run_bd_json(&["mol", "distill", epic_id.trim(), &name, "--json"], &path).await?;
    parse_distill(&value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn lists_formulas_and_tolerates_null() {
        assert!(parse_list(&json!({"data": null})).is_empty());
        let list = parse_list(&json!({"data": [{
            "name": "auth-flow", "type": "workflow", "description": "",
            "source": "/r/.beads/formulas/auth-flow.formula.json", "steps": 3, "vars": 1
        }, {"type": "workflow"}]}));
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].steps, 3);
        assert_eq!(list[0].kind, "workflow");
    }

    #[test]
    fn reads_vars_and_steps() {
        let detail = parse_detail(&json!({"data": {
            "formula": "release",
            "description": "Ship it",
            "vars": {
                "zone": {"description": "Where", "default": "eu", "enum": ["eu", "us"]},
                "version": {"description": "Version", "required": true}
            },
            "steps": [
                {"id": "build", "title": "Build {{version}}", "priority": 1},
                {"id": "ship", "title": "Ship", "type": "chore", "depends_on": ["build"]}
            ]
        }}));
        assert_eq!(detail.name, "release");
        assert_eq!(detail.vars[0].name, "version", "required vars first");
        assert_eq!(detail.vars[1].default.as_deref(), Some("eu"));
        assert_eq!(detail.vars[1].options, vec!["eu", "us"]);
        assert_eq!(detail.steps[0].issue_type, "task");
        assert_eq!(detail.steps[1].depends_on, vec!["build"]);
    }

    #[test]
    fn builds_pour_arguments() {
        let vars = vec![VarValue {
            name: "area".into(),
            value: "Billing = new".into(),
        }];
        let args = pour_args("auth-flow", &vars, Some(" ada ")).expect("args");
        assert_eq!(
            args,
            [
                "mol",
                "pour",
                "auth-flow",
                "--var",
                "area=Billing = new",
                "--assignee",
                "ada",
                "--json"
            ]
        );
        assert!(pour_args("--all", &[], None).is_err());
        let bad = vec![VarValue {
            name: "a b".into(),
            value: String::new(),
        }];
        assert!(pour_args("ok", &bad, None).is_err());
        assert_eq!(pour_args("ok", &[], Some("  ")).expect("args").len(), 4);
    }

    #[test]
    fn reads_pour_and_distill_answers() {
        let pour =
            parse_pour(&json!({"data": {"new_epic_id": "fx-mol-1", "created": 4}})).expect("pour");
        assert_eq!(pour.root_id, "fx-mol-1");
        assert_eq!(pour.created, 4);
        assert!(pour.renamed);
        assert!(parse_pour(&json!({"data": {}})).is_err());
        let distill = parse_distill(&json!({"data": {
            "formula_name": "auth-flow", "formula_path": "/r/f.json", "steps": 3
        }}))
        .expect("distill");
        assert_eq!(distill.steps, 3);
        assert!(parse_distill(&json!({})).is_err());
    }
}
