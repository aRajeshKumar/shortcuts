//! Suggested changes in review comments: the ```` ```suggestion ```` block a
//! reviewer writes on lines, and the file those lines become once it is
//! applied.

/// The one suggestion in `body`: `Ok(None)` when it has none, `Err` when it
/// has more than one (each would need its own lines) or one never closes.
pub fn suggestion_in(body: &str) -> Result<Option<String>, String> {
    let mut found: Option<String> = None;
    let mut lines = body.lines();
    while let Some(line) = lines.next() {
        let trimmed = line.trim_start();
        let fence = trimmed.chars().take_while(|c| *c == '`').count();
        if fence < 3 || trimmed[fence..].trim() != "suggestion" {
            continue;
        }
        if found.is_some() {
            return Err("The comment suggests more than one change".into());
        }
        let mut text: Vec<&str> = Vec::new();
        let mut closed = false;
        for line in lines.by_ref() {
            let inner = line.trim();
            if inner.len() >= fence && inner.chars().all(|c| c == '`') {
                closed = true;
                break;
            }
            text.push(line);
        }
        if !closed {
            return Err("The suggestion's code block never closes".into());
        }
        found = Some(text.join("\n"));
    }
    Ok(found)
}

/// `file` with lines `start..=end` (counted from 1) replaced by `suggestion`;
/// an empty suggestion deletes them. Keeps the file's line endings and
/// whether it ends with one.
pub fn apply(file: &str, start: usize, end: usize, suggestion: &str) -> Result<String, String> {
    let crlf = file.contains("\r\n");
    let newline = if crlf { "\r\n" } else { "\n" };
    let ends = file.ends_with('\n');
    let body = file.strip_suffix(newline).or_else(|| file.strip_suffix('\n')).unwrap_or(file);
    let mut lines: Vec<&str> =
        if file.is_empty() { Vec::new() } else { body.split(newline).collect() };
    if start == 0 || start > end || end > lines.len() {
        return Err(format!(
            "The suggestion is on lines {start}-{end}, but the file has {} lines",
            lines.len()
        ));
    }
    let replacement: Vec<&str> =
        if suggestion.is_empty() { Vec::new() } else { suggestion.lines().collect() };
    lines.splice(start - 1..end, replacement);
    let mut out = lines.join(newline);
    if ends && !lines.is_empty() {
        out.push_str(newline);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_one_suggestion() {
        let body = "Shorter:\n```suggestion\nlet x = 1;\nlet y = 2;\n```\nThanks";
        assert_eq!(suggestion_in(body).unwrap().as_deref(), Some("let x = 1;\nlet y = 2;"));
        assert_eq!(suggestion_in("```suggestion\n```").unwrap().as_deref(), Some(""));
        assert_eq!(
            suggestion_in("````suggestion\n```rust\n````").unwrap().as_deref(),
            Some("```rust")
        );
        assert_eq!(suggestion_in("Looks good\n```rust\nx\n```").unwrap(), None);
        assert!(suggestion_in("```suggestion\na\n```\n```suggestion\nb\n```").is_err());
        assert!(suggestion_in("```suggestion\na").is_err());
    }

    #[test]
    fn replaces_the_lines_and_keeps_line_endings() {
        assert_eq!(apply("a\nb\nc\n", 2, 2, "B").unwrap(), "a\nB\nc\n");
        assert_eq!(apply("a\nb\nc", 1, 2, "x\ny\nz").unwrap(), "x\ny\nz\nc");
        assert_eq!(apply("a\r\nb\r\nc\r\n", 2, 3, "").unwrap(), "a\r\n");
        assert_eq!(apply("a\nb\n", 1, 2, "").unwrap(), "");
        assert!(apply("a\nb\n", 2, 3, "x").is_err());
        assert!(apply("a\n", 0, 1, "x").is_err());
    }
}
