use regex::Regex;
use std::sync::LazyLock;

const KEY_TAIL: &str = "(?:token|secret|password|passwd|pwd|cookie|authorization|sessionkey)";

static MARKER_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)token|secret|password|cookie|authorization|bearer").unwrap());

static PLAIN_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r#"(?i)("[^"]*{KEY_TAIL}"\s*:\s*")(?:\\.|[^"\\])*("?)"#
    ))
    .unwrap()
});

static ESCAPED_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r#"(?i)(\\"[^"\\]*{KEY_TAIL}\\"\s*:\s*\\")(?:\\\\.|[^"\\])*(\\"?)"#
    ))
    .unwrap()
});

static BARE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r#"(?i)((?:[A-Za-z0-9_.-]*{KEY_TAIL})\b\s*[=:]\s*)([A-Za-z0-9+/=_-]{{16,}})"#
    ))
    .unwrap()
});

static BEARER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(Bearer\s+)([A-Za-z0-9._~+/=-]{16,})").unwrap()
});

pub fn redact_json_text(text: &str) -> String {
    if !MARKER_RE.is_match(text) {
        return text.to_string();
    }
    let s = PLAIN_RE.replace_all(text, |caps: &regex::Captures| {
        format!(
            "{}***{}",
            caps.get(1).map(|m| m.as_str()).unwrap_or(""),
            caps.get(2).map(|m| m.as_str()).unwrap_or("")
        )
    });
    let s = ESCAPED_RE.replace_all(&s, |caps: &regex::Captures| {
        format!(
            "{}***{}",
            caps.get(1).map(|m| m.as_str()).unwrap_or(""),
            caps.get(2).map(|m| m.as_str()).unwrap_or("")
        )
    });
    let s = BARE_RE.replace_all(&s, |caps: &regex::Captures| {
        format!("{}***", caps.get(1).map(|m| m.as_str()).unwrap_or(""))
    });
    let s = BEARER_RE.replace_all(&s, |caps: &regex::Captures| {
        format!("{}***", caps.get(1).map(|m| m.as_str()).unwrap_or(""))
    });
    s.into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_keys_escaped_json_and_bare_tokens() {
        assert_eq!(
            redact_json_text(r#"{"serverInfoToken":"ABC"}"#),
            r#"{"serverInfoToken":"***"}"#
        );
        assert_eq!(
            redact_json_text(r#"{"watchToken":"ABC"}"#),
            r#"{"watchToken":"***"}"#
        );
        assert_eq!(
            redact_json_text(r#"{"raw":"{\"serverInfoToken\":\"ABC\"}"}"#),
            r#"{"raw":"{\"serverInfoToken\":\"***\"}"}"#
        );
        assert_eq!(
            redact_json_text("token=eyJhbGciOiJIUzI1NiJ9 rest"),
            "token=*** rest"
        );
        assert_eq!(
            redact_json_text("authorization: Bearer eyJhbGciOiJIUzI1NiJ9"),
            "authorization: Bearer ***"
        );
        assert_eq!(redact_json_text("token=short"), "token=short");
        assert_eq!(redact_json_text("plain text"), "plain text");
        assert_eq!(
            redact_json_text(r#"{"serverInfoToken":"A"}\n{"serverInfoToken":"B"}"#),
            r#"{"serverInfoToken":"***"}\n{"serverInfoToken":"***"}"#
        );
    }
}
