use coc_native_core::shared_chat::*;

fn text(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

#[test]
fn prompt_visibility_strips_only_leading_instructions_and_trailing_files() {
    let input = text("<chat-style>x</chat-style>\n<coc-chat-mode>x</coc-chat-mode>\nUser\n\n<attached_file name=\"x\">\nbody\n</attached_file>");
    assert_eq!(visible_prompt_text(&input), text("User"));
    assert!(visible_prompt_text(&text("<selected_skills>cut")).is_empty());
    let quote = text("Why <chat-style>x</chat-style>?");
    assert_eq!(visible_prompt_text(&quote), quote);
    assert_eq!(
        strip_attached_file_blocks(&text("User\n\n<attached_file name=\"cut")),
        text("User")
    );
}

#[test]
fn display_titles_are_plain_text_for_existing_records_and_prompt_fallbacks() {
    assert_eq!(plain_title_text(" Mine "), " Mine ");
    assert_eq!(
        plain_title_text("Locate `encodeWav16` Definition"),
        "Locate encodeWav16 Definition"
    );
    assert_eq!(
        chat_display_title(
            &text("Locate `encodeWav16` Definition"),
            &text("generated"),
            &text("prompt")
        ),
        text("Locate encodeWav16 Definition")
    );
    assert_eq!(
        chat_display_title(&text("```"), &text("Use `encodeWav16`"), &text("prompt")),
        text("Use encodeWav16")
    );
    assert_eq!(
        chat_display_title(&text(""), &text(""), &text("Find `encodeWav16` callers")),
        text("Find encodeWav16 callers")
    );
    assert_eq!(
        chat_display_title(
            &text(""),
            &text(""),
            &text("<attached_file name=\"`encodeWav16`.rs\">\ncode\n</attached_file>")
        ),
        text("encodeWav16.rs")
    );
}

#[test]
fn trailing_file_blocks_do_not_swallow_text_after_an_earlier_block() {
    let typed = "<attached_file name=\"x.txt\" size=\"2\">\nhi\n</attached_file>";
    let own = "MY OWN WORDS";
    let message = format!(
        "{typed}\n{own}\n\n<attached_file name=\"one.txt\" size=\"1\">\n1\n</attached_file>\n\n<attached_file name=\"two.txt\" size=\"1\">\n2\n</attached_file>"
    );
    let units = text(&message);
    assert_eq!(
        String::from_utf16_lossy(&strip_attached_file_blocks(&units)),
        format!("{typed}\n{own}")
    );
    assert_eq!(
        attached_file_blocks(&units)
            .iter()
            .map(|file| String::from_utf16_lossy(&file.name))
            .collect::<Vec<_>>(),
        ["one.txt", "two.txt"]
    );
}

#[test]
fn previews_preserve_unpaired_utf16_surrogates() {
    let mut input = vec![97; 76];
    input.extend([0xd83d, 0xde00]);
    input.extend([98; 10]);
    let preview = build_prompt_preview(&input);
    assert_eq!(preview.len(), 80);
    assert_eq!(&preview[76..], &[0xd83d, 46, 46, 46]);
}
