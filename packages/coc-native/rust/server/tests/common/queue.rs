//! The queue of the workspace `w1`, changed from outside, and what the parts
//! that add tasks to it are answered.

use coc_native_core::ralph::json::Js;
use coc_server::queue_place;
use coc_server::task_queues::TaskQueues;
use serde_json::{json, Value};

use super::{Answers, NodeAnswer};

/// The one queue of its tests.
const QUEUE: u64 = 1;

#[derive(Clone)]
pub struct Queue(TaskQueues);

impl Queue {
    pub fn new(queues: &TaskQueues) -> Queue {
        Queue(queues.clone())
    }

    pub fn change(&self, op: &str, args: Value) {
        let Some(Js::Arr(args)) = Js::parse(&args.to_string()) else { panic!("no arguments") };
        self.0.place(QUEUE, "w1", "/w1").unwrap();
        self.0.make(QUEUE, op, &args).unwrap();
    }

    /// Puts each task in this queue, unless `instead`, which hears of all of
    /// them, has an answer of its own.
    pub fn answers(
        &self,
        instead: impl Fn(&Value) -> Option<Value> + Send + Sync + 'static,
    ) -> Answers {
        let (adding, changing) = (self.clone(), self.clone());
        let add = NodeAnswer::reply(move |body| {
            let body: Value = serde_json::from_str(body).unwrap();
            let mut task: Value = serde_json::from_str(body["task"].as_str().unwrap()).unwrap();
            task["repoId"] = json!("w1");
            let answer = instead(&task).unwrap_or_else(|| {
                adding.change("enqueue", json!([task]));
                json!({ "result": { "id": task["id"] } })
            });
            answer.to_string()
        });
        let change = NodeAnswer::reply(move |body| {
            let body: Value = serde_json::from_str(body).unwrap();
            assert_eq!((&body["queue"], &body["op"]), (&json!(1), &json!("enqueue")));
            let args: Value = serde_json::from_str(body["args"].as_str().unwrap()).unwrap();
            changing.change("enqueue", args);
            json!({ "result": { "results": [true] } }).to_string()
        });
        let settings = json!({
            "autoRouting": false, "defaultProvider": "copilot", "browser": false, "tiers": null,
            "models": null,
        });
        Answers::from([
            ("queue-add", add),
            ("queue-change", change),
            ("queue-context", json!({ "queue": 1 }).into()),
            ("queue-new-chat", settings.into()),
            // Asked only for a sandbox or a workspace with no folder.
            (queue_place::QUERY, json!({ "cwd": "/srv", "sandbox": null }).into()),
        ])
    }

    pub fn ends(&self, task: &str) {
        self.change("markStarted", json!([task]));
        self.change("markCompleted", json!([task, null]));
    }
}
