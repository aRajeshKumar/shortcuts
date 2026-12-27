//! The settings that once kept parts of CoC in its Node server, which is gone.
//! One that still asks for Node stops the start: running without what the user
//! chose would hide that it does nothing.

use std::ffi::OsString;

const PREFIXES: [&str; 3] = ["COC_STORE_OWNER_", "COC_SERVICE_OWNER_", "COC_TURN_OWNER_"];

/// The error when one of `vars` asks for the Node server.
pub fn refuse(vars: impl IntoIterator<Item = (OsString, OsString)>) -> Result<(), String> {
    let asks = |(name, value): (OsString, OsString)| {
        let (name, value) = (name.into_string().ok()?, value.into_string().ok()?);
        let value = value.trim();
        let node = match name.as_str() {
            "COC_SERVER_WITHOUT_NODE" => value == "0",
            "COC_CLI_OWNER" => value.eq_ignore_ascii_case("node"),
            _ => {
                PREFIXES.iter().any(|prefix| name.starts_with(prefix))
                    && value.eq_ignore_ascii_case("node")
            }
        };
        node.then(|| format!("{name}={value}"))
    };
    let mut asking: Vec<_> = vars.into_iter().filter_map(asks).collect();
    if asking.is_empty() {
        return Ok(());
    }
    asking.sort();
    let asking = asking.join(", ");
    Err(format!("CoC has no Node server any more, which {asking} asks for. Remove the setting"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told(vars: &[(&str, &str)]) -> Result<(), String> {
        refuse(vars.iter().map(|(name, value)| (name.into(), value.into())))
    }

    #[test]
    fn a_setting_that_asks_for_node_stops_the_start() {
        for (name, value) in [
            ("COC_STORE_OWNER_QUEUE", " Node "),
            ("COC_SERVICE_OWNER_CHAT_SERVICE", "node"),
            ("COC_TURN_OWNER_CLAUDE", "node"),
            ("COC_SERVER_WITHOUT_NODE", "0"),
            ("COC_CLI_OWNER", "node"),
        ] {
            let error = told(&[("PATH", "node"), (name, value)]).unwrap_err();
            assert!(error.contains(&format!("{name}={}", value.trim())), "{error}");
            assert!(!error.contains("PATH"), "{error}");
        }
    }

    #[test]
    fn one_that_asks_for_this_server_is_fine() {
        let ours = [("COC_STORE_OWNER_QUEUE", "server"), ("COC_TURN_OWNER_CLAUDE", "")];
        assert_eq!(told(&ours), Ok(()));
        assert_eq!(told(&[("COC_SERVER_WITHOUT_NODE", "1"), ("COC_SERVER_NODE", "node")]), Ok(()));
    }
}
