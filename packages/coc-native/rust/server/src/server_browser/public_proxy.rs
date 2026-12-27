//! The only way out of the browser for outside websites: a SOCKS proxy on this
//! machine that looks each name up itself and connects to nothing but public
//! addresses. What it checked is what it connects to, so a site can't change
//! its address in between.

use std::future::Future;
use std::io::{self, Error, ErrorKind};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

use coc_native_core::server_browser::is_public;
use tokio::io::{copy_bidirectional, AsyncReadExt, AsyncWriteExt};
use tokio::net::{lookup_host, TcpListener, TcpStream};
use tokio::task::AbortHandle;
use tokio::time::timeout;
use url::{Host, Url};

const LOOKUP: Duration = Duration::from_secs(10);
const CONNECT: Duration = Duration::from_secs(15);
/// How long the browser may take to say where it wants to go.
const HELLO: Duration = Duration::from_secs(10);
/// So that a proxy that can't accept right now doesn't spin.
const PAUSE: Duration = Duration::from_millis(100);

const VERSION: u8 = 5;
const CONNECTED: u8 = 0;
const NOT_ALLOWED: u8 = 2;
const UNREACHABLE: u8 = 4;
const UNSUPPORTED: u8 = 7;

/// Runs until it is dropped.
pub struct PublicProxy {
    port: u16,
    accepting: AbortHandle,
}

impl Drop for PublicProxy {
    fn drop(&mut self) {
        self.accepting.abort();
    }
}

impl PublicProxy {
    pub async fn start() -> io::Result<Self> {
        Self::with(connect_public).await
    }

    async fn with<Connecting>(
        connect: impl Fn(String, u16) -> Connecting + Clone + Send + 'static,
    ) -> io::Result<Self>
    where
        Connecting: Future<Output = io::Result<TcpStream>> + Send + 'static,
    {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let port = listener.local_addr()?.port();
        let accepting = tokio::spawn(async move {
            loop {
                match listener.accept().await {
                    // A connection that fails is the page's to report.
                    Ok((browser, _)) => drop(tokio::spawn(serve(browser, connect.clone()))),
                    Err(_) => tokio::time::sleep(PAUSE).await,
                }
            }
        });
        Ok(Self { port, accepting: accepting.abort_handle() })
    }

    /// Sends everything of a Chromium through here: no name is looked up
    /// elsewhere, this machine is no exception, and WebRTC, which would go past
    /// a proxy, stays off the network.
    pub fn switches(&self) -> Vec<String> {
        vec![
            format!("--proxy-server=socks5://127.0.0.1:{}", self.port),
            "--proxy-bypass-list=<-loopback>".to_owned(),
            "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1".to_owned(),
            // Chrome listens to the first, Chromium's headless shell to the second.
            "--webrtc-ip-handling-policy=disable_non_proxied_udp".to_owned(),
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp".to_owned(),
        ]
    }
}

/// That the host of `url` has a public address. One without any address is the
/// browser's to report.
pub async fn check(url: &str) -> Result<(), String> {
    let Ok(url) = Url::parse(url) else { return Ok(()) };
    let host = match url.host() {
        Some(Host::Domain(name)) => name.to_owned(),
        Some(Host::Ipv4(ip)) => ip.to_string(),
        Some(Host::Ipv6(ip)) => ip.to_string(),
        None => return Ok(()),
    };
    match public_addresses(&host, 0).await {
        Err(error) if error.kind() == ErrorKind::PermissionDenied => {
            Err(format!("{host} is on the server's own network. Only public websites open here"))
        }
        _ => Ok(()),
    }
}

/// `PermissionDenied` when all its addresses are private.
async fn public_addresses(host: &str, port: u16) -> io::Result<Vec<SocketAddr>> {
    let found: Vec<_> = timeout(LOOKUP, lookup_host((host, port))).await??.collect();
    let public: Vec<_> = found.iter().copied().filter(|address| is_public(address.ip())).collect();
    if public.is_empty() && !found.is_empty() {
        return Err(ErrorKind::PermissionDenied.into());
    }
    Ok(public)
}

async fn connect_public(host: String, port: u16) -> io::Result<TcpStream> {
    let mut last = Error::from(ErrorKind::NotFound);
    for address in public_addresses(&host, port).await? {
        match timeout(CONNECT, TcpStream::connect(address)).await {
            Ok(Ok(stream)) if is_own(&stream) => last = ErrorKind::PermissionDenied.into(),
            Ok(Ok(stream)) => return Ok(stream),
            Ok(Err(error)) => last = error,
            Err(late) => last = late.into(),
        }
    }
    Err(last)
}

/// Whether it leads to this machine: its public address, seen from here, has
/// no firewall in front.
fn is_own(stream: &TcpStream) -> bool {
    match (stream.local_addr(), stream.peer_addr()) {
        (Ok(here), Ok(there)) => here.ip() == there.ip(),
        _ => true,
    }
}

async fn serve<Connecting>(
    mut browser: TcpStream,
    connect: impl Fn(String, u16) -> Connecting,
) -> io::Result<()>
where
    Connecting: Future<Output = io::Result<TcpStream>>,
{
    let (host, port) = match timeout(HELLO, asked(&mut browser)).await?? {
        Some(asked) => asked,
        None => return answer(&mut browser, UNSUPPORTED).await,
    };
    let mut site = match connect(host, port).await {
        Ok(site) => site,
        Err(error) if error.kind() == ErrorKind::PermissionDenied => {
            return answer(&mut browser, NOT_ALLOWED).await;
        }
        Err(_) => return answer(&mut browser, UNREACHABLE).await,
    };
    answer(&mut browser, CONNECTED).await?;
    let _ = (browser.set_nodelay(true), site.set_nodelay(true));
    copy_bidirectional(&mut browser, &mut site).await.map(drop)
}

/// The host and port the browser wants (RFC 1928); `None` for anything but a
/// connection.
async fn asked(browser: &mut TcpStream) -> io::Result<Option<(String, u16)>> {
    let bad = || Error::from(ErrorKind::InvalidData);
    if browser.read_u8().await? != VERSION {
        return Err(bad());
    }
    let methods = browser.read_u8().await?;
    bytes(browser, methods).await?;
    // No sign-in: it only reaches what anyone on this machine can.
    browser.write_all(&[VERSION, 0]).await?;
    let mut request = [0; 4];
    browser.read_exact(&mut request).await?;
    let [VERSION, command, _, kind] = request else { return Err(bad()) };
    let host = match kind {
        1 => IpAddr::from(Ipv4Addr::from(browser.read_u32().await?)).to_string(),
        3 => {
            let length = browser.read_u8().await?;
            String::from_utf8(bytes(browser, length).await?).map_err(|_| bad())?
        }
        4 => IpAddr::from(Ipv6Addr::from(browser.read_u128().await?)).to_string(),
        _ => return Err(bad()),
    };
    let port = browser.read_u16().await?;
    Ok((command == 1).then_some((host, port)))
}

async fn bytes(browser: &mut TcpStream, count: u8) -> io::Result<Vec<u8>> {
    let mut bytes = vec![0; count.into()];
    browser.read_exact(&mut bytes).await?;
    Ok(bytes)
}

async fn answer(browser: &mut TcpStream, said: u8) -> io::Result<()> {
    browser.write_all(&[VERSION, said, 0, 1, 0, 0, 0, 0, 0, 0]).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Asks for `host`, and returns the answer's code with the connection.
    async fn ask(proxy: &PublicProxy, command: u8, host: &str, port: u16) -> (u8, TcpStream) {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, proxy.port)).await.unwrap();
        stream.write_all(&[VERSION, 1, 0]).await.unwrap();
        let mut hello = [0; 2];
        stream.read_exact(&mut hello).await.unwrap();
        assert_eq!(hello, [VERSION, 0]);
        let mut request = vec![VERSION, command, 0];
        match host.parse::<IpAddr>() {
            Ok(IpAddr::V4(ip)) => request.extend([&[1][..], &ip.octets()].concat()),
            Ok(IpAddr::V6(ip)) => request.extend([&[4][..], &ip.octets()].concat()),
            Err(_) => request.extend([&[3, host.len() as u8][..], host.as_bytes()].concat()),
        }
        request.extend(port.to_be_bytes());
        stream.write_all(&request).await.unwrap();
        let mut answer = [0; 10];
        stream.read_exact(&mut answer).await.unwrap();
        (answer[1], stream)
    }

    #[tokio::test]
    async fn nothing_private_is_reached_by_name_or_address() {
        let secret = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = secret.local_addr().unwrap().port();
        let proxy = PublicProxy::start().await.unwrap();
        for host in ["localhost", "127.0.0.1", "::1", "::ffff:127.0.0.1", "169.254.169.254"] {
            assert_eq!(ask(&proxy, 1, host, port).await.0, NOT_ALLOWED, "{host}");
        }
        // Listening for others, or UDP.
        assert_eq!(ask(&proxy, 2, "example.com", 80).await.0, UNSUPPORTED);
        assert_eq!(ask(&proxy, 3, "example.com", 80).await.0, UNSUPPORTED);
        assert!(check("http://localhost:3000/").await.unwrap_err().starts_with("localhost is on"));
        assert!(check("http://[::1]/").await.is_err());
        // No name is reported here.
        assert_eq!(check("https://nowhere.invalid/").await, Ok(()));
    }

    #[tokio::test]
    async fn what_a_site_and_the_browser_say_passes_through() {
        let site = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = site.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut stream, _) = site.accept().await.unwrap();
            assert!(is_own(&stream));
            let mut said = String::new();
            stream.read_to_string(&mut said).await.unwrap();
            stream.write_all(format!("heard {said}").as_bytes()).await.unwrap();
        });
        let connect = move |host: String, port: u16| async move {
            assert_eq!((host.as_str(), port), ("example.com", 443));
            TcpStream::connect(address).await
        };
        let proxy = PublicProxy::with(connect).await.unwrap();
        let (said, mut stream) = ask(&proxy, 1, "example.com", 443).await;
        assert_eq!(said, CONNECTED);
        stream.write_all(b"hello").await.unwrap();
        stream.shutdown().await.unwrap();
        let mut heard = String::new();
        stream.read_to_string(&mut heard).await.unwrap();
        assert_eq!(heard, "heard hello");
        // Nothing listens once the browser is gone.
        let port = proxy.port;
        drop(proxy);
        while TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.is_ok() {
            tokio::time::sleep(PAUSE).await;
        }
    }
}
