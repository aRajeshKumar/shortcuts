//! Question identity and answer delivery windows. The server supplies the
//! stored keys and the identity of the task that claimed the delivered prefix.
//! These rules do not prove browser events or database durability.

use vstd::prelude::*;

verus! {

pub struct QuestionKey {
    pub batch_id: String,
    pub question_id: String,
}

/// Never pair an answer by position or by an ID from another batch.
pub fn matching_question(
    keys: &Vec<QuestionKey>,
    batch_id: &str,
    question_id: &str,
) -> (r: Option<usize>)
    ensures
        r.is_some() ==> {
            let i = r.unwrap() as int;
            &&& 0 <= i < keys.len()
            &&& keys@[i].batch_id@ == batch_id@
            &&& keys@[i].question_id@ == question_id@
        },
        r.is_none() ==> forall|i: int| 0 <= i < keys.len() ==>
            keys@[i].batch_id@ != batch_id@ || keys@[i].question_id@ != question_id@,
{
    let mut i: usize = 0;
    while i < keys.len()
        invariant
            i <= keys.len(),
            forall|j: int| 0 <= j < i ==>
                keys@[j].batch_id@ != batch_id@ || keys@[j].question_id@ != question_id@,
        decreases keys.len() - i,
    {
        if keys[i].batch_id.as_str() == batch_id
            && keys[i].question_id.as_str() == question_id {
            return Some(i);
        }
        i += 1;
    }
    None
}

/// A retry of the claiming task sees only its prefix. Every other task sees
/// only the unclaimed suffix, including answers appended after an interruption.
pub fn delivery_window(total: usize, given: Option<usize>, same_task: bool) -> (r: (usize, usize))
    ensures
        r.0 <= r.1 <= total,
        given.is_none() ==> r == (0usize, total),
        given.is_some() && same_task ==>
            r.0 == 0 && r.1 == if given.unwrap() <= total { given.unwrap() } else { total },
        given.is_some() && !same_task ==>
            r.0 == if given.unwrap() <= total { given.unwrap() } else { total },
        !same_task ==> r.1 == total,
{
    match given {
        None => (0, total),
        Some(count) => {
            let end = if count <= total { count } else { total };
            if same_task { (0, end) } else { (end, total) }
        }
    }
}

} // verus!

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_both_keys_not_the_position() {
        let keys = vec![
            QuestionKey { batch_id: "old".into(), question_id: "machine".into() },
            QuestionKey { batch_id: "new".into(), question_id: "screenshot".into() },
        ];
        assert_eq!(matching_question(&keys, "new", "screenshot"), Some(1));
        assert_eq!(matching_question(&keys, "new", "machine"), None);
        assert_eq!(matching_question(&keys, "old", "screenshot"), None);
        assert_eq!(matching_question(&keys, "new", "missing"), None);
    }

    #[test]
    fn a_new_task_never_replays_a_claimed_prefix() {
        assert_eq!(delivery_window(3, None, false), (0, 3));
        assert_eq!(delivery_window(3, Some(1), true), (0, 1));
        assert_eq!(delivery_window(3, Some(1), false), (1, 3));
        assert_eq!(delivery_window(1, Some(1), false), (1, 1));
        assert_eq!(delivery_window(1, Some(5), false), (1, 1));
    }
}
