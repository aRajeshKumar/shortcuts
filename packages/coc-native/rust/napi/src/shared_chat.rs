use coc_native_core::shared_chat as core;
use napi::bindgen_prelude::{Either, Null, Utf16String};
use napi_derive::napi;

#[napi(object)]
pub struct SharedChatConstants {
    pub page_turns: u32,
    pub prompt_preview_max_length: u32,
    pub ask_user_resume_block_tag: String,
    pub ralph_instructions_block_tag: String,
    pub injected_prompt_block_tags: Vec<String>,
}

#[napi]
pub fn shared_chat_constants() -> SharedChatConstants {
    SharedChatConstants {
        page_turns: core::PAGE_TURNS,
        prompt_preview_max_length: core::PROMPT_PREVIEW_MAX_LENGTH as u32,
        ask_user_resume_block_tag: core::ASK_USER_RESUME_BLOCK_TAG.into(),
        ralph_instructions_block_tag: core::RALPH_INSTRUCTIONS_BLOCK_TAG.into(),
        injected_prompt_block_tags: core::INJECTED_PROMPT_BLOCK_TAGS.map(String::from).to_vec(),
    }
}

#[napi(object)]
/// Parsed SSE metadata and payload; metadata alone never dispatches a frame.
#[allow(dead_code)]
pub struct SseFrame {
    pub event: Option<Utf16String>,
    pub data: Utf16String,
    pub id: Option<Utf16String>,
}

#[napi(object)]
#[allow(dead_code)]
pub struct SseBuffer {
    pub frames: Vec<SseFrame>,
    pub rest: Utf16String,
}

#[napi(object)]
/// One file appended to a stored user prompt.
#[allow(dead_code)]
pub struct AttachedFileBlock {
    pub name: Utf16String,
    /// Empty for an inlined text file.
    pub path: Utf16String,
    /// Empty when the stored block has no MIME type.
    pub r#type: Utf16String,
    /// Bytes, or -1 when the stored block has no valid size.
    pub size: f64,
    /// Empty when the block names a saved path.
    pub content: Utf16String,
}

#[napi(object)]
/// Fields a chat title can come from, most explicit first.
#[allow(dead_code)]
pub struct ChatTitleSource {
    pub custom_title: Option<Either<Utf16String, Null>>,
    pub title: Option<Either<Utf16String, Null>>,
    pub prompt_preview: Option<Either<Utf16String, Null>>,
}
