//! The environment switches that older releases used to choose between the Node
//! server and `coc-server`.

/// Whether an environment variable is one of these switches
/// (`COC_STORE_OWNER_*`, `COC_SERVICE_OWNER_*`, `COC_TURN_OWNER_*`, the two
/// front ones and `COC_SERVER_WITHOUT_NODE`). What the CoC server starts must
/// not inherit them: a CoC of an older release started there would run with
/// them too.
pub fn is_rust_switch(name: &str) -> bool {
    let name = name.to_ascii_uppercase();
    ["COC_STORE_OWNER_", "COC_SERVICE_OWNER_", "COC_TURN_OWNER_"]
        .iter()
        .any(|prefix| name.starts_with(prefix))
        || ["COC_SERVE_RUST_FRONT", "COC_DESKTOP_RUST_FRONT", "COC_SERVER_WITHOUT_NODE"]
            .contains(&name.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_every_rust_switch() {
        for name in [
            "COC_STORE_OWNER_QUEUE",
            "COC_TURN_OWNER_X",
            "coc_service_owner_y",
            "COC_SERVE_RUST_FRONT",
            "COC_SERVER_WITHOUT_NODE",
        ] {
            assert!(is_rust_switch(name), "{name}");
        }
        for name in ["COC_DATA_DIR", "PATH", "COC_SERVE_RUST_FRONT_X"] {
            assert!(!is_rust_switch(name), "{name}");
        }
    }
}
