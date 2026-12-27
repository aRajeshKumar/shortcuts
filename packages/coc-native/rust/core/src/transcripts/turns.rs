//! The reconstructed conversation model and the helpers every provider shares
//! (ports of `transcript-parser-core.ts`).
//!
//! Tool calls live in one arena: a turn's `toolCalls` and its timeline items
//! hold indexes, so a later result updates the call everywhere it appears, as
//! the shared object reference does in JavaScript.

use std::collections::HashMap;

pub use coc_base::js_text::{is_js_space, js_trim};

use super::json::{write_js_string, Json};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    User,
    Assistant,
}

#[derive(Debug)]
pub struct ToolCall {
    pub id: String,
    pub tool_name: String,
    /// `None` is `undefined` (omitted); `Some(Json::Null)` is a recorded `null`.
    pub args: Option<Json>,
    pub result: Option<String>,
    pub error: Option<String>,
    pub status: &'static str,
    pub start_time: Option<String>,
    pub end_time: Option<String>,
}

#[derive(Debug)]
pub struct TimelineItem {
    pub kind: &'static str,
    pub timestamp: String,
    pub content: Option<String>,
    pub tool: Option<usize>,
}

#[derive(Debug)]
pub struct Turn {
    pub role: Role,
    pub content: String,
    pub timestamp: Option<String>,
    pub turn_index: Option<usize>,
    pub tool_calls: Option<Vec<usize>>,
    pub timeline: Vec<TimelineItem>,
    pub images: Option<Vec<String>>,
    pub thinking: Option<String>,
    pub skill_names: Option<Vec<String>>,
    pub model: Option<String>,
}

/// Turns plus the tool-call arena they index into.
#[derive(Debug, Default)]
pub struct Conversation {
    pub turns: Vec<Turn>,
    pub tools: Vec<ToolCall>,
    pub tool_ids: HashMap<String, usize>,
}

impl Conversation {
    pub fn new_turn(&mut self, role: Role, timestamp: Option<&str>) -> usize {
        self.turns.push(Turn {
            role,
            content: String::new(),
            timestamp: timestamp.map(str::to_owned),
            turn_index: None,
            tool_calls: None,
            timeline: Vec::new(),
            images: None,
            thinking: None,
            skill_names: None,
            model: None,
        });
        self.turns.len() - 1
    }

    /// `appendText`: join with a blank line; assistant text is also a timeline item.
    pub fn append_text(&mut self, turn: usize, text: &str, timestamp: Option<&str>) {
        if text.is_empty() {
            return;
        }
        let turn = &mut self.turns[turn];
        join_paragraph(&mut turn.content, text);
        if turn.role == Role::Assistant {
            turn.timeline.push(TimelineItem {
                kind: "content",
                timestamp: timestamp.unwrap_or("").to_owned(),
                content: Some(text.to_owned()),
                tool: None,
            });
        }
    }

    pub fn append_thinking(&mut self, turn: usize, text: &str) {
        if text.is_empty() {
            return;
        }
        let thinking = self.turns[turn].thinking.get_or_insert_with(String::new);
        join_paragraph(thinking, text);
    }

    /// `addToolStart`: register the call by id and record it on the turn.
    pub fn add_tool_start(
        &mut self,
        turn: usize,
        id: &str,
        tool_name: &str,
        args: Option<Json>,
        timestamp: Option<&str>,
    ) -> usize {
        self.tools.push(ToolCall {
            id: id.to_owned(),
            tool_name: tool_name.to_owned(),
            args,
            result: None,
            error: None,
            status: "running",
            start_time: timestamp.map(str::to_owned),
            end_time: None,
        });
        let tool = self.tools.len() - 1;
        self.tool_ids.insert(id.to_owned(), tool);
        let owner = &mut self.turns[turn];
        owner.tool_calls.get_or_insert_with(Vec::new).push(tool);
        owner.timeline.push(TimelineItem {
            kind: "tool-start",
            timestamp: timestamp.unwrap_or("").to_owned(),
            content: None,
            tool: Some(tool),
        });
        tool
    }

    pub fn stamp_all(&mut self) {
        for (index, turn) in self.turns.iter_mut().enumerate() {
            turn.turn_index = Some(index);
        }
    }

    /// The turns as a JSON array matching `ReconstructedConversationTurn[]`.
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(1024);
        out.push('[');
        for (index, turn) in self.turns.iter().enumerate() {
            if index > 0 {
                out.push(',');
            }
            self.write_turn(&mut out, turn);
        }
        out.push(']');
        out
    }

    fn write_turn(&self, out: &mut String, turn: &Turn) {
        out.push_str("{\"role\":");
        out.push_str(match turn.role {
            Role::User => "\"user\"",
            Role::Assistant => "\"assistant\"",
        });
        out.push_str(",\"content\":");
        write_js_string(out, &turn.content);
        if let Some(timestamp) = &turn.timestamp {
            out.push_str(",\"timestamp\":");
            write_js_string(out, timestamp);
        }
        if let Some(index) = turn.turn_index {
            out.push_str(&format!(",\"turnIndex\":{index}"));
        }
        if let Some(tools) = &turn.tool_calls {
            out.push_str(",\"toolCalls\":[");
            for (i, tool) in tools.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                self.write_tool(out, *tool);
            }
            out.push(']');
        }
        out.push_str(",\"timeline\":[");
        for (i, item) in turn.timeline.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"type\":\"");
            out.push_str(item.kind);
            out.push_str("\",\"timestamp\":");
            write_js_string(out, &item.timestamp);
            if let Some(content) = &item.content {
                out.push_str(",\"content\":");
                write_js_string(out, content);
            }
            if let Some(tool) = item.tool {
                out.push_str(",\"toolCall\":");
                self.write_tool(out, tool);
            }
            out.push('}');
        }
        out.push(']');
        write_string_list(out, "images", turn.images.as_deref());
        if let Some(thinking) = &turn.thinking {
            out.push_str(",\"thinking\":");
            write_js_string(out, thinking);
        }
        write_string_list(out, "skillNames", turn.skill_names.as_deref());
        if let Some(model) = &turn.model {
            out.push_str(",\"model\":");
            write_js_string(out, model);
        }
        out.push('}');
    }

    fn write_tool(&self, out: &mut String, tool: usize) {
        let call = &self.tools[tool];
        out.push_str("{\"id\":");
        write_js_string(out, &call.id);
        out.push_str(",\"toolName\":");
        write_js_string(out, &call.tool_name);
        if let Some(args) = &call.args {
            out.push_str(",\"args\":");
            args.write(out);
        }
        out.push_str(",\"status\":\"");
        out.push_str(call.status);
        out.push('"');
        for (key, value) in [
            ("startTime", &call.start_time),
            ("endTime", &call.end_time),
            ("result", &call.result),
            ("error", &call.error),
        ] {
            if let Some(value) = value {
                out.push_str(",\"");
                out.push_str(key);
                out.push_str("\":");
                write_js_string(out, value);
            }
        }
        out.push('}');
    }
}

fn write_string_list(out: &mut String, key: &str, values: Option<&[String]>) {
    let Some(values) = values else { return };
    out.push_str(",\"");
    out.push_str(key);
    out.push_str("\":[");
    for (i, value) in values.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        write_js_string(out, value);
    }
    out.push(']');
}

fn join_paragraph(target: &mut String, text: &str) {
    if !target.is_empty() {
        target.push_str("\n\n");
    }
    target.push_str(text);
}
