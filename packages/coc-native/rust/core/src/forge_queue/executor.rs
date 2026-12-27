//! When a failed task is retried, how long a task may run, and when a pause
//! marker's pause ends.

/// `DEFAULT_TASK_CONFIG.retryAttempts`.
pub const DEFAULT_RETRY_ATTEMPTS: f64 = 3.0;
/// `DEFAULT_TASK_CONFIG.retryDelayMs`.
pub const DEFAULT_RETRY_DELAY_MS: f64 = 1000.0;
/// `DEFAULT_TASK_CONFIG.timeoutMs` (`DEFAULT_AI_TIMEOUT_MS`, 8 hours).
pub const DEFAULT_TASK_TIMEOUT_MS: f64 = 8.0 * 60.0 * 60.0 * 1000.0;

/// What to do with a failed task.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum FailurePlan {
    /// Wait `delay_ms`, requeue, and report attempt `attempt`.
    Retry {
        delay_ms: f64,
        attempt: f64,
    },
    Fail,
}

/// `retryOnFailure && (retryCount || 0) < (retryAttempts ?? 3)`, waiting
/// `retryDelayMs ?? 1000` first.
pub fn failure_plan(
    retry_on_failure: bool,
    retry_count: Option<f64>,
    retry_attempts: Option<f64>,
    retry_delay_ms: Option<f64>,
) -> FailurePlan {
    let count = retry_count.filter(|c| *c != 0.0 && !c.is_nan()).unwrap_or(0.0);
    let attempts = retry_attempts.unwrap_or(DEFAULT_RETRY_ATTEMPTS);
    if retry_on_failure && count < attempts {
        FailurePlan::Retry {
            delay_ms: retry_delay_ms.unwrap_or(DEFAULT_RETRY_DELAY_MS),
            attempt: count + 1.0,
        }
    } else {
        FailurePlan::Fail
    }
}

/// How long a task may run (`timeoutMs ?? 8h`); `None` when `0`, which
/// means no limit.
pub fn task_timeout_ms(timeout_ms: Option<f64>) -> Option<f64> {
    let timeout = timeout_ms.unwrap_or(DEFAULT_TASK_TIMEOUT_MS);
    (timeout != 0.0).then_some(timeout)
}

/// When a pause marker's pause ends: `now + hours * 60 * 60 * 1000`, or
/// `None` (until resumed) without a duration.
pub fn marker_pause_until(duration_hours: Option<f64>, now: f64) -> Option<f64> {
    duration_hours.map(|h| now + h * 60.0 * 60.0 * 1000.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failure_plans() {
        assert_eq!(failure_plan(false, None, None, None), FailurePlan::Fail);
        assert_eq!(
            failure_plan(true, None, None, None),
            FailurePlan::Retry { delay_ms: 1000.0, attempt: 1.0 }
        );
        assert_eq!(failure_plan(true, Some(3.0), None, None), FailurePlan::Fail);
        assert_eq!(
            failure_plan(true, Some(f64::NAN), Some(1.0), Some(0.0)),
            FailurePlan::Retry { delay_ms: 0.0, attempt: 1.0 }
        );
        assert_eq!(failure_plan(true, Some(0.0), Some(0.0), None), FailurePlan::Fail);
    }

    #[test]
    fn timeouts_and_marker_deadlines() {
        assert_eq!(task_timeout_ms(None), Some(28_800_000.0));
        assert_eq!(task_timeout_ms(Some(0.0)), None);
        assert_eq!(task_timeout_ms(Some(-0.0)), None);
        assert_eq!(task_timeout_ms(Some(5.0)), Some(5.0));
        assert_eq!(marker_pause_until(None, 10.0), None);
        assert_eq!(marker_pause_until(Some(0.5), 10.0), Some(1_800_010.0));
    }
}
