//! Dev Tunnel admission decisions used by `coc-server`.
//!
//! Proved for every input: a selected port is exactly the port reported by
//! the current child, never a host-port fallback; expired or replaced attempts
//! cannot select an unreported port; missing or changed identities are refused.
//!
//! Assumed and covered by server tests: the connector parses its own child's
//! output, compares identities literally, and checks health at the selected
//! endpoint. These proofs do not establish network identity authenticity.

use vstd::prelude::*;

verus! {

#[derive(Debug, PartialEq, Eq)]
pub enum PortStep {
    Wait,
    Refuse,
    Use(u16),
}

pub open spec fn port_step_spec(current: bool, reported: Option<u16>, expired: bool) -> PortStep {
    if !current {
        PortStep::Refuse
    } else {
        match reported {
            Some(port) => if port > 0 { PortStep::Use(port) } else { PortStep::Refuse },
            None => if expired { PortStep::Refuse } else { PortStep::Wait },
        }
    }
}

pub fn forwarding_port(current: bool, reported: Option<u16>, expired: bool) -> (r: PortStep)
    ensures
        r == port_step_spec(current, reported, expired),
        match r {
            PortStep::Use(port) => current && port > 0 && reported == Some(port),
            PortStep::Wait => current && reported.is_none() && !expired,
            PortStep::Refuse => !current || reported == Some(0) || (reported.is_none() && expired),
        },
{
    if !current {
        PortStep::Refuse
    } else {
        match reported {
            Some(port) => if port > 0 { PortStep::Use(port) } else { PortStep::Refuse },
            None => if expired { PortStep::Refuse } else { PortStep::Wait },
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum IdentityCheck {
    Accept,
    Missing,
    Changed,
}

pub open spec fn identity_spec(observed: bool, known: bool, matches: bool) -> IdentityCheck {
    if !observed {
        IdentityCheck::Missing
    } else if known && !matches {
        IdentityCheck::Changed
    } else {
        IdentityCheck::Accept
    }
}

pub fn check_identity(observed: bool, known: bool, matches: bool) -> (r: IdentityCheck)
    ensures
        r == identity_spec(observed, known, matches),
        (r == IdentityCheck::Accept) == (observed && (!known || matches)),
        (r == IdentityCheck::Missing) == !observed,
        (r == IdentityCheck::Changed) == (observed && known && !matches),
{
    if !observed {
        IdentityCheck::Missing
    } else if known && !matches {
        IdentityCheck::Changed
    } else {
        IdentityCheck::Accept
    }
}

/// Even when a different listener is healthy, admission can only use the
/// current child's reported port and an accepted destination identity.
pub proof fn lemma_admission_has_no_fallback(
    current: bool, reported: Option<u16>, expired: bool,
    observed: bool, known: bool, matches: bool, port: u16, other_port: u16,
)
    requires
        port_step_spec(current, reported, expired) == PortStep::Use(port),
        identity_spec(observed, known, matches) == IdentityCheck::Accept,
        reported != Some(other_port),
    ensures
        current,
        reported == Some(port),
        port > 0,
        port != other_port,
        observed,
        known ==> matches,
{
}

} // verus!
