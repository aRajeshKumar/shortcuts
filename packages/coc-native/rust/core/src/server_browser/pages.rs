//! Which pages the server's browser may show, and which cookies come with a
//! shared sign-in. A cookie's value only passes through: no error or log may
//! hold one.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use url::{Host, Url};

use crate::ralph::json::Js;
use crate::shared_helpers::browser::site;

const LOCAL_PAGES_ONLY: &str = "This browser runs on the CoC server and opens only pages that machine serves, such as http://localhost:3000";

fn shared(sites: &Js) -> Vec<String> {
    match sites {
        Js::Arr(sites) => sites.iter().map(Js::js_string).collect(),
        _ => Vec::new(),
    }
}

/// An http(s) page on this machine: `localhost`, `*.localhost` or a loopback
/// address, on any port.
fn is_local(url: &str) -> bool {
    Url::parse(url).is_ok_and(|url| matches!(url.scheme(), "http" | "https")) && site(url).is_none()
}

/// Whether a window may show `url` at the top level: this machine's pages, and
/// over https the sites whose sign-in was shared with that window.
pub(super) fn allowed(url: &str, sites: &Js) -> bool {
    is_local(url)
        || url.starts_with("https:") && site(url).is_some_and(|site| shared(sites).contains(&site))
}

pub(super) fn refusal(url: &str, sites: &Js) -> String {
    let sites = shared(sites);
    if sites.is_empty() {
        return format!("{LOCAL_PAGES_ONLY}. Blocked: {url}");
    }
    let sites = sites.join(", ");
    format!(
        "This window opens only {sites} and pages the CoC server's machine serves. Blocked: {url}"
    )
}

/// Whether the browser for outside websites may show `url` at the top level:
/// any http(s) page but this machine's and those at private addresses. What a
/// name leads to is only known once it is looked up.
pub(super) fn outside(url: &str) -> bool {
    let private = |url: Url| match url.host() {
        Some(Host::Ipv4(ip)) => !is_public(ip.into()),
        Some(Host::Ipv6(ip)) => !is_public(ip.into()),
        _ => false,
    };
    site(url).is_some() && !Url::parse(url).is_ok_and(private)
}

pub(super) fn outside_refusal(url: &str) -> String {
    format!(
        "Only public websites open here, not addresses on the server's own network. Blocked: {url}"
    )
}

/// Whether `ip` is an address of the public internet: not this machine, its
/// networks (Tailscale's too), or where a cloud tells its machines their
/// secrets.
pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => is_public_v4(ip),
        IpAddr::V6(ip) => ip.to_ipv4_mapped().map_or_else(|| is_public_v6(ip), is_public_v4),
    }
}

fn is_public_v4(ip: Ipv4Addr) -> bool {
    // Azure's own service for its machines, at an address like any other.
    const AZURE: Ipv4Addr = Ipv4Addr::new(168, 63, 129, 16);
    let [a, b, c, _] = ip.octets();
    let reserved = matches!(
        (a, b, c),
        (0 | 10 | 127 | 224.., ..)
            | (100, 64..=127, _)
            | (169, 254, _)
            | (172, 16..=31, _)
            | (192, 0, 0 | 2)
            | (192, 88, 99)
            | (192, 168, _)
            | (198, 18 | 19, _)
            | (198, 51, 100)
            | (203, 0, 113)
    );
    !reserved && ip != AZURE
}

/// Only the part that is given out, without the ranges that stand for IPv4
/// addresses or examples.
fn is_public_v6(ip: Ipv6Addr) -> bool {
    let [a, b, ..] = ip.segments();
    let given_out = a & 0xe000 == 0x2000;
    let special = matches!((a, b), (0x2001, 0..=0x1ff | 0xdb8) | (0x2002, _) | (0x3fff, 0..=0xfff));
    given_out && !special
}

/// The site of a shared sign-in and its own cookies, as DevTools stores them.
/// Cookies of any other site are left out.
pub(super) fn sign_in(url: &str, cookies: &Js) -> Result<Js, String> {
    let site_of = |url: &str| site(url).filter(|_| url.starts_with("https:"));
    let site = site_of(url).ok_or("Only an https site can share its sign-in")?;
    let cookies = match cookies {
        Js::Arr(cookies) => cookies.as_slice(),
        _ => &[],
    };
    let own: Vec<Js> = cookies
        .iter()
        .filter_map(|cookie| {
            let domain = cookie.prop("domain").js_string();
            let host = domain.strip_prefix('.').unwrap_or(&domain);
            let path = cookie.prop("path").js_string();
            (site_of(&format!("https://{host}/")).as_ref() == Some(&site))
                .then(|| stored_cookie(cookie, &domain, &format!("https://{host}{path}")))
        })
        .collect();
    if own.is_empty() {
        return Err(format!("There is no sign-in for {site} to share"));
    }
    Ok(Js::obj(vec![("site", Js::Str(site)), ("cookies", Js::Arr(own))]))
}

/// Without a `domain`, Chromium keeps a cookie to the exact host, as `__Host-`
/// cookies require.
fn stored_cookie(cookie: &Js, domain: &str, url: &str) -> Js {
    let keys = ["name", "value", "path", "secure", "httpOnly", "sameSite", "expires"];
    let mut fields: Vec<(&str, Js)> = keys.iter().map(|key| (*key, cookie.prop(key))).collect();
    fields.push(("url", Js::str(url)));
    if domain.starts_with('.') {
        fields.push(("domain", Js::str(domain)));
    }
    Js::obj(fields)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outside_websites_are_only_public_ones() {
        for url in [
            "https://google.com/",
            "http://example.com:8080/a?b",
            "http://93.184.216.34/",
            "https://[2606:4700::1111]/",
            // Its address is looked up later.
            "http://intranet/",
        ] {
            assert!(outside(url), "{url}");
        }
        for url in [
            "http://localhost:3000/",
            "http://app.localhost/",
            "http://127.0.0.1/",
            // Other ways to write 127.0.0.1 and 169.254.169.254.
            "http://2130706433/",
            "http://0x7f.1/",
            "http://2852039166/",
            "http://[::ffff:169.254.169.254]/",
            "http://169.254.169.254/latest/meta-data/",
            "http://0.0.0.0/",
            "http://192.168.1.1/",
            "http://[::1]/",
            "http://[fd00:ec2::254]/",
            "file:///etc/passwd",
            "chrome://version",
            "data:text/html,hi",
            "javascript:1",
            "about:blank",
            "no address",
            "",
        ] {
            assert!(!outside(url), "{url}");
        }
    }

    #[test]
    fn private_and_reserved_addresses_are_not_public() {
        for ip in [
            "0.0.0.0",
            "10.1.2.3",
            "100.64.0.1",
            "100.100.100.200",
            "127.0.0.1",
            "168.63.129.16",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.255",
            "192.0.0.192",
            "192.0.2.1",
            "192.168.0.1",
            "198.19.0.1",
            "198.51.100.1",
            "203.0.113.1",
            "224.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "::ffff:10.0.0.1",
            "::127.0.0.1",
            "64:ff9b::a00:1",
            "fc00::1",
            "fd7a:115c:a1e0::1",
            "fe80::1",
            "ff02::1",
            "2001::1",
            "2001:db8::1",
            "2002:7f00:1::",
            "3fff::1",
        ] {
            assert!(!is_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "1.1.1.1",
            "100.63.0.1",
            "100.128.0.1",
            "172.15.0.1",
            "172.32.0.1",
            "192.0.1.1",
            "198.17.0.1",
            "223.255.255.255",
            "::ffff:8.8.8.8",
            "2001:4860:4860::8888",
            "2606:4700::1111",
            "2a00:1450::1",
        ] {
            assert!(is_public(ip.parse().unwrap()), "{ip}");
        }
    }
}
