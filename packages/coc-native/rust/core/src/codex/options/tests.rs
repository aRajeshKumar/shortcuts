use super::*;

#[test]
fn turn_input_prepends_system_message_and_keeps_codex_images() {
    let files =
        vec!["a.png".to_owned(), "b.svg".to_owned(), "c.WEBP".to_owned(), "d.txt".to_owned()];
    let turn = turn_input("hi", Some("be brief"), &files);
    assert_eq!(turn.text, "[System instructions]:\nbe brief\n\nhi");
    assert_eq!(turn.image_paths, ["a.png", "c.WEBP"]);
    let plain = turn_input("hi", Some(""), &[]);
    assert_eq!(plain, TurnInput { text: "hi".into(), image_paths: vec![] });
    assert_eq!(turn_input("", None, &[]).text, "");
}

#[test]
fn display_path_drops_verbatim_prefixes() {
    assert_eq!(display_path(Path::new(r"\\?\C:\a")), r"C:\a");
    assert_eq!(display_path(Path::new(r"\\?\UNC\srv\share")), r"\\srv\share");
    assert_eq!(display_path(Path::new("/a/b")), "/a/b");
}

#[test]
fn a_request_that_only_reads_keeps_the_shell_and_no_way_out() {
    let config = read_only_config("[mcp_servers.github]\ncommand = \"x\"\n");
    let features = config.prop("features");
    assert!(features.prop("shell_tool").truthy() && features.prop("unified_exec").truthy());
    assert!(!features.prop("browser_use").truthy() && !features.prop("hooks").truthy());
    assert_eq!(config.prop("web_search"), Js::str("disabled"));
    assert_eq!(config.prop("mcp_servers").prop("github").prop("enabled"), Js::Bool(false));
}
