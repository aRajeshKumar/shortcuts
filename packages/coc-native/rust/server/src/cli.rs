//! `coc-server --port <p> --host <h> [--node <path>] [--entry <index.js>]
//! -- <extra serve args>`.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

pub const USAGE: &str = "\
Usage: coc-server [options] [-- <extra args for `coc serve`>]

Runs the CoC server.

Options:
  -p, --port <port>          Port to listen on (default 4000; 0 picks one)
  -H, --host <host>          Address to bind (default 127.0.0.1)
      --node <path>          Node executable for extensions and scripts
                             (env COC_SERVER_NODE, default `node`)
      --entry <path>         packages/coc/dist/index.js, beside CoC's own files
                             (env COC_SERVER_ENTRY; default: found next to this binary)
      --ready-file <path>    Write the address this listens on there once the
                             server answers
      --forward-stdin        Take requests to stop from stdin, and stop when it
                             ends (a parent's control channel)
  -h, --help                 Show this help
";

#[derive(Debug, PartialEq)]
pub struct Options {
    pub port: u16,
    pub host: String,
    pub node: OsString,
    pub entry: Option<PathBuf>,
    /// Take requests to stop from stdin ([`crate::own_stop`]).
    pub forward_stdin: bool,
    pub extra: Vec<OsString>,
    /// Gets the address listened on, as one line, once the server answers.
    pub ready_file: Option<PathBuf>,
    /// Show the dashboard in the browser once the server answers.
    pub open_page: bool,
}

impl Options {
    /// The defaults; `env` reads the fallbacks.
    pub fn new(env: impl Fn(&str) -> Option<OsString>) -> Self {
        let filled = |key: &str| env(key).filter(|value| !value.is_empty());
        Self {
            port: 4000,
            host: "127.0.0.1".into(),
            node: filled("COC_SERVER_NODE").unwrap_or_else(|| "node".into()),
            entry: filled("COC_SERVER_ENTRY").map(PathBuf::from),
            forward_stdin: false,
            extra: Vec::new(),
            ready_file: None,
            open_page: false,
        }
    }
}

#[derive(Debug, PartialEq)]
pub enum Parsed {
    Run(Options),
    Help,
}

/// Parse `args` (without the program name). `env` reads the fallbacks.
pub fn parse(
    args: impl IntoIterator<Item = OsString>,
    env: impl Fn(&str) -> Option<OsString>,
) -> Result<Parsed, String> {
    let mut options = Options::new(env);
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        let text = arg.to_string_lossy().into_owned();
        let (flag, inline) = match text.split_once('=') {
            Some((flag, value)) if flag.starts_with("--") => {
                (flag.to_owned(), Some(value.to_owned()))
            }
            _ => (text.clone(), None),
        };
        let mut value = |name: &str| -> Result<OsString, String> {
            match inline.clone() {
                Some(v) => Ok(v.into()),
                None => args.next().ok_or_else(|| format!("{name} needs a value")),
            }
        };
        match flag.as_str() {
            "--" => {
                options.extra.extend(args.by_ref());
                break;
            }
            "-h" | "--help" => return Ok(Parsed::Help),
            "-p" | "--port" => {
                let raw = value("--port")?;
                options.port = raw
                    .to_str()
                    .and_then(|s| s.parse().ok())
                    .ok_or_else(|| format!("invalid --port {}", raw.to_string_lossy()))?;
            }
            "-H" | "--host" => {
                options.host = value("--host")?.to_string_lossy().into_owned();
            }
            "--node" => options.node = value("--node")?,
            "--forward-stdin" => options.forward_stdin = true,
            "--entry" => options.entry = Some(value("--entry")?.into()),
            "--ready-file" => options.ready_file = Some(value("--ready-file")?.into()),
            _ => return Err(format!("unknown option {text} (pass `coc serve` options after --)")),
        }
    }
    Ok(Parsed::Run(options))
}

/// The CoC CLI entry: the one `given`, that of `COC_SERVER_ENTRY`, or the one
/// found from this program, else from the current folder.
pub fn entry(given: Option<PathBuf>) -> Option<PathBuf> {
    let named = || std::env::var_os("COC_SERVER_ENTRY").filter(|entry| !entry.is_empty());
    given.or_else(|| named().map(PathBuf::from)).or_else(|| {
        // An installed `coc` may be a link to this program.
        let exe = std::env::current_exe().ok().map(|exe| coc_base::paths::real_entry(&exe));
        find_entry(exe.as_deref(), std::env::current_dir().ok().as_deref())
    })
}

/// `packages/coc/dist/index.js` of the repository, or the installed coc
/// package's, under the nearest ancestor of `exe` (the binary sits in
/// `packages/coc-native/rust/target/<profile>/`, in the installed coc-native
/// package or at the top of a server archive), else of `cwd`. A server archive
/// has the package without that script.
fn find_entry(exe: Option<&Path>, cwd: Option<&Path>) -> Option<PathBuf> {
    let places = ["packages/coc", "node_modules/@plusplusoneplusplus/coc"];
    [exe, cwd]
        .into_iter()
        .flatten()
        .flat_map(Path::ancestors)
        .flat_map(|dir| places.map(|place| dir.join(place).join("dist").join("index.js")))
        .find(|candidate| candidate.is_file() || is_without_script(candidate))
}

/// Whether `entry` is of a server archive (`scripts/build-server-archive.mjs`):
/// coc's files are there, but not the script.
pub fn is_without_script(entry: &Path) -> bool {
    let build = Path::new("server").join("core").join("build-info.js");
    !entry.is_file() && entry.with_file_name(build).is_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(args: &[&str], env: &[(&str, &str)]) -> Result<Parsed, String> {
        let env: Vec<(String, OsString)> =
            env.iter().map(|(k, v)| (k.to_string(), OsString::from(v))).collect();
        parse(args.iter().map(OsString::from), move |key| {
            env.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone())
        })
    }

    fn options(args: &[&str], env: &[(&str, &str)]) -> Options {
        match run(args, env).unwrap() {
            Parsed::Run(options) => options,
            Parsed::Help => panic!("help"),
        }
    }

    #[test]
    fn defaults() {
        let o = options(&[], &[]);
        assert_eq!(o.port, 4000);
        assert_eq!(o.host, "127.0.0.1");
        assert_eq!(o.node, "node");
        assert_eq!(o.entry, None);
        assert!(!o.forward_stdin);
        assert!(o.extra.is_empty());
    }

    #[test]
    fn flags_env_and_passthrough() {
        let o = options(
            &[
                "-p",
                "0",
                "--host=::1",
                "--entry",
                "e.js",
                "--ready-file",
                "r",
                "--forward-stdin",
                "--",
                "-d",
                "x",
                "--mcp",
            ],
            &[("COC_SERVER_NODE", "/opt/node"), ("COC_SERVER_ENTRY", "ignored.js")],
        );
        assert_eq!(o.port, 0);
        assert_eq!(o.host, "::1");
        assert_eq!(o.node, "/opt/node");
        assert_eq!(o.entry, Some(PathBuf::from("e.js")));
        assert_eq!(o.ready_file, Some(PathBuf::from("r")));
        assert!(o.forward_stdin);
        assert_eq!(o.extra, vec![OsString::from("-d"), "x".into(), "--mcp".into()]);
        assert_eq!(options(&["--node", "n"], &[("COC_SERVER_NODE", "env")]).node, "n");
        assert_eq!(options(&[], &[("COC_SERVER_ENTRY", "env.js")]).entry, Some("env.js".into()));
    }

    #[test]
    fn errors_and_help() {
        assert_eq!(run(&["--help"], &[]), Ok(Parsed::Help));
        assert!(run(&["--port"], &[]).unwrap_err().contains("needs a value"));
        assert!(run(&["--port", "x"], &[]).unwrap_err().contains("invalid --port"));
        assert!(run(&["-d", "x"], &[]).unwrap_err().contains("after --"));
    }

    #[test]
    fn finds_the_entry_above_the_binary() {
        let root = std::env::temp_dir().join(format!("coc-server-entry-{}", std::process::id()));
        let dist = root.join("packages/coc/dist");
        std::fs::create_dir_all(&dist).unwrap();
        std::fs::write(dist.join("index.js"), "").unwrap();
        let exe = root.join("packages/coc-native/rust/target/debug/coc-server");
        assert_eq!(find_entry(Some(&exe), None), Some(dist.join("index.js")));
        assert_eq!(find_entry(None, Some(&root)), Some(dist.join("index.js")));
        let packages = root.join("lib/node_modules/@plusplusoneplusplus");
        std::fs::create_dir_all(packages.join("coc/dist")).unwrap();
        std::fs::write(packages.join("coc/dist/index.js"), "").unwrap();
        let installed = packages.join("coc-native/prebuilt/linux-x64-gnu/coc-server");
        let found = find_entry(Some(&installed), None).unwrap();
        assert!(found.ends_with("@plusplusoneplusplus/coc/dist/index.js"), "{found:?}");
        assert!(!is_without_script(&found));
        std::fs::remove_file(&found).unwrap();
        assert!(!is_without_script(&found));
        let core = found.with_file_name("server").join("core");
        std::fs::create_dir_all(&core).unwrap();
        std::fs::write(core.join("build-info.js"), "").unwrap();
        assert!(is_without_script(&found));
        assert_eq!(find_entry(Some(&root.join("lib/coc")), None), Some(found));
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(find_entry(Some(&exe), None), None);
    }
}
