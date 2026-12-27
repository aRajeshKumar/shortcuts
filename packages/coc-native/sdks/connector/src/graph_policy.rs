//! Graph backend rules: how HTTP statuses map to failures, and how channel message HTML becomes plain text.

pub struct NativeGraphFailure {
    pub code: String,
    pub outcome: String,
}

/// The failure code and delivery outcome for a Graph HTTP status.
pub fn graph_http_failure(status: u32) -> NativeGraphFailure {
    let code = match status {
        401 => "authentication",
        429 => "rate-limited",
        408 | 504 => "timeout",
        500.. => "unavailable",
        400.. => "rejected",
        _ => "protocol",
    };
    let outcome = if (400..500).contains(&status) && status != 408 {
        "rejected"
    } else {
        "unknown"
    };
    NativeGraphFailure {
        code: code.into(),
        outcome: outcome.into(),
    }
}

fn skip_space(chars: &[char], mut i: usize) -> usize {
    while i < chars.len() && (chars[i].is_whitespace() || chars[i] == '\u{feff}') {
        i += 1;
    }
    i
}

fn matches_word(chars: &[char], at: usize, word: &str) -> Option<usize> {
    let end = at + word.chars().count();
    (end <= chars.len()
        && chars[at..end]
            .iter()
            .zip(word.chars())
            .all(|(a, b)| a.to_ascii_lowercase() == b))
    .then_some(end)
}

/// End of `<br\s*/?>` or `</p|div|li>` that starts at `i`.
fn line_break_end(chars: &[char], i: usize) -> Option<usize> {
    if let Some(end) = matches_word(chars, i, "<br") {
        let mut j = skip_space(chars, end);
        if chars.get(j) == Some(&'/') {
            j += 1;
        }
        return (chars.get(j) == Some(&'>')).then_some(j + 1);
    }
    let end = matches_word(chars, i, "</")?;
    ["p", "div", "li"]
        .iter()
        .find_map(|tag| matches_word(chars, end, tag).filter(|e| chars.get(*e) == Some(&'>')))
        .map(|e| e + 1)
}

/// Line breaks for `<br>` and closing block tags, then every remaining tag removed.
pub fn graph_html_to_text(html: String) -> String {
    let chars: Vec<char> = html.chars().collect();
    let mut broken = String::with_capacity(html.len());
    let mut i = 0;
    while i < chars.len() {
        match (chars[i] == '<')
            .then(|| line_break_end(&chars, i))
            .flatten()
        {
            Some(end) => {
                broken.push('\n');
                i = end;
            }
            None => {
                broken.push(chars[i]);
                i += 1;
            }
        }
    }
    let chars: Vec<char> = broken.chars().collect();
    let mut text = String::with_capacity(broken.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '<' {
            if let Some(close) = chars[i..].iter().position(|c| *c == '>') {
                i += close + 1;
                continue;
            }
        }
        text.push(chars[i]);
        i += 1;
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_statuses() {
        let f = |s| {
            let m = graph_http_failure(s);
            (m.code, m.outcome)
        };
        assert_eq!(f(401), ("authentication".into(), "rejected".into()));
        assert_eq!(f(408), ("timeout".into(), "unknown".into()));
        assert_eq!(f(429), ("rate-limited".into(), "rejected".into()));
        assert_eq!(f(504), ("timeout".into(), "unknown".into()));
        assert_eq!(f(503), ("unavailable".into(), "unknown".into()));
        assert_eq!(f(404), ("rejected".into(), "rejected".into()));
        assert_eq!(f(302), ("protocol".into(), "unknown".into()));
    }

    #[test]
    fn html_becomes_text() {
        assert_eq!(
            graph_html_to_text("<p>a<br/>b<BR >c</p><div>d</div>".into()),
            "a\nb\nc\nd\n"
        );
        assert_eq!(
            graph_html_to_text("x <b>bold</b> <at id=\"0\">Me</at>".into()),
            "x bold Me"
        );
        assert_eq!(graph_html_to_text("1 < 2".into()), "1 < 2");
        assert_eq!(graph_html_to_text("<a <br>x".into()), "<a \nx");
    }
}
