//! DNS policy shared by remote requests. The HTTP client connects directly to
//! the same socket addresses validated here. A local model has a separate policy.
use std::{
    io,
    net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs},
    time::Duration,
};

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(ip.is_private()
        || ip.is_link_local()
        || ip.is_loopback()
        || ip.is_documentation()
        || a == 0
        || a >= 224
        || (a == 100 && (64..=127).contains(&b))
        || (a == 198 && matches!(b, 18 | 19))
        || (a == 192 && matches!((b, c), (0, 0) | (88, 99))))
}
fn public(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v4) => public_v4(v4),
        IpAddr::V6(v6) => {
            let [a, b, ..] = v6.segments();
            // Ordinary global unicast only. Do not accept transition tunnels.
            (0x2000..=0x3fff).contains(&a)
                && a != 0x2002
                && !(a == 0x2001 && (b <= 0x1ff || b == 0xdb8))
                && !(a == 0x3fff && b < 0x1000)
        }
    }
}
fn checked(addresses: Vec<SocketAddr>, local: bool) -> io::Result<Vec<SocketAddr>> {
    if addresses.is_empty()
        || addresses.iter().any(|s| {
            let ip = s.ip().to_canonical();
            if local {
                !ip.is_loopback()
            } else {
                !public(ip)
            }
        })
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Unapproved network destination",
        ));
    }
    Ok(addresses)
}
// Some OS VPNs assign synthetic addresses from the benchmarking ranges.
// This exception is limited to the built-in HTTPS catalogues and model CDN.
// User-configured model hosts always pass through the stricter check above.
fn provider_alias(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v) => matches!(v.octets(), [198, 18 | 19, _, _]),
        IpAddr::V6(v) => matches!(v.segments(), [0x2001, 2, 0, ..]),
    }
}
fn fixed_service(target: &str) -> bool {
    let Some(host) = target.strip_suffix(":443") else {
        return false;
    };
    matches!(
        host,
        "surfaces-graphql.splice.com"
            | "spliceblob.splice.com"
            | "splice-res.cloudinary.com"
            | "api.lotsofsounds.com"
            | "files.lotsofsounds.com"
            | "www.lotsofsounds.com"
            | "freesound.org"
            | "www.freesound.org"
            | "cdn.freesound.org"
            | "huggingface.co"
    ) || host.ends_with(".huggingface.co")
        || host.ends_with(".hf.co")
        // Signed Splice preview MP3s live on regional S3 buckets whose exact
        // host can change. The catalogue only stores URLs validated to HTTPS,
        // the `/audio_samples/` prefix and `.mp3` on such hosts, and every
        // resolved address still has to be public (no rebind to internal nets).
        || host.ends_with(".amazonaws.com")
}
pub fn resolve(target: &str) -> io::Result<Vec<SocketAddr>> {
    if !fixed_service(target) {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("Unknown provider host: {target}"),
        ));
    }
    let addresses = target.to_socket_addrs()?.collect::<Vec<_>>();
    if !addresses.is_empty() && addresses.iter().all(|s| provider_alias(s.ip())) {
        return Ok(addresses);
    }
    checked(addresses, false)
}
pub fn model_endpoint(url: &url::Url) -> anyhow::Result<bool> {
    let host = url
        .host()
        .ok_or_else(|| anyhow::anyhow!("模型接口缺少主机地址"))?;
    match host {
        url::Host::Domain(host) if host == "localhost" || host.ends_with(".localhost") => Ok(true),
        url::Host::Domain(name) => {
            let s = name.trim_end_matches('.');
            anyhow::ensure!(
                s.contains('.')
                    && ![".local", ".localhost", ".internal", ".lan", ".home.arpa"]
                        .iter()
                        .any(|suffix| s.ends_with(suffix)),
                "请使用公网域名或 localhost"
            );
            Ok(false)
        }
        url::Host::Ipv4(ip) => model_ip(IpAddr::V4(ip)),
        url::Host::Ipv6(ip) => model_ip(IpAddr::V6(ip)),
    }
}
fn model_ip(ip: IpAddr) -> anyhow::Result<bool> {
    let ip = ip.to_canonical();
    anyhow::ensure!(
        ip.is_loopback() || public(ip),
        "请使用公网地址或本机回环地址"
    );
    Ok(ip.is_loopback())
}
pub fn model_resolver(local: bool) -> impl Fn(&str) -> io::Result<Vec<SocketAddr>> + Send + Sync {
    move |target| checked(target.to_socket_addrs()?.collect(), local)
}

/// Adapter that turns our allow-listed `resolve` / `model_resolver` closures
/// into ureq 3's resolver trait. Addresses stay inside the closure's own
/// validation, so the DNS-pinning guarantees are unchanged.
pub struct PinResolver<F>(F);

impl<F> std::fmt::Debug for PinResolver<F> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PinResolver")
    }
}

impl<F> ureq::unversioned::resolver::Resolver for PinResolver<F>
where
    F: Fn(&str) -> io::Result<Vec<SocketAddr>> + Send + Sync + 'static,
{
    fn resolve(
        &self,
        uri: &ureq::http::Uri,
        _config: &ureq::config::Config,
        _timeout: ureq::unversioned::transport::NextTimeout,
    ) -> Result<ureq::unversioned::resolver::ResolvedSocketAddrs, ureq::Error> {
        let authority = uri
            .authority()
            .ok_or_else(|| ureq::Error::BadUri(uri.to_string()))?;
        let port = match uri.port_u16() {
            Some(port) => port,
            None => match uri.scheme_str() {
                Some("https") => 443,
                Some("http") => 80,
                _ => return Err(ureq::Error::BadUri(uri.to_string())),
            },
        };
        let addrs = (self.0)(&format!("{}:{port}", authority.host())).map_err(ureq::Error::Io)?;
        // ureq_proto's ArrayVec starts empty; `from_fn` only fills placeholder
        // slots that `push` overwrites.
        let mut out = ureq::unversioned::resolver::ResolvedSocketAddrs::from_fn(|_| {
            SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0)
        });
        for addr in addrs.into_iter().take(16) {
            out.push(addr);
        }
        if out.is_empty() {
            return Err(ureq::Error::HostNotFound);
        }
        Ok(out)
    }
}

/// Build a ureq 3 agent whose DNS goes through `resolve` (allow-list plus
/// public-IP checks) instead of the system resolver. `read_secs == 0` means
/// no per-read timeout, matching the previous ureq 2 configs.
pub fn ureq_agent<F>(
    resolve: F,
    https_only: bool,
    redirects: u32,
    connect_secs: u64,
    global_secs: u64,
    read_secs: u64,
    user_agent: Option<&'static str>,
) -> ureq::Agent
where
    F: Fn(&str) -> io::Result<Vec<SocketAddr>> + Send + Sync + 'static,
{
    let mut config = ureq::Agent::config_builder()
        // ureq 3 picks up HTTP(S)_PROXY from the environment by default; that
        // would hand the proxy host (often 127.0.0.1) to the DNS-pinning
        // resolver and fail every request. This app always connects directly.
        .proxy(None)
        .https_only(https_only)
        .max_redirects(redirects)
        .timeout_connect(Some(Duration::from_secs(connect_secs)))
        .timeout_global(Some(Duration::from_secs(global_secs)))
        // Visual bursts (covers/waveforms) hit one CDN host many times in a
        // row; the default pool (3 idle per host, 15 s) forces most of them
        // into fresh TLS handshakes.
        .max_idle_connections(32)
        .max_idle_connections_per_host(16)
        .max_idle_age(Duration::from_secs(60));
    if read_secs > 0 {
        config = config.timeout_per_read(Some(Duration::from_secs(read_secs)));
    }
    if let Some(ua) = user_agent {
        config = config.user_agent(ua);
    }
    ureq::Agent::with_parts(
        config.build(),
        ureq::unversioned::transport::DefaultConnector::default(),
        PinResolver(resolve),
    )
}

/// Everything that is not a definite HTTP status code — the conditions worth
/// one fresh-connection retry, mirroring the old `Error::Transport` match.
pub fn transport_like(err: &ureq::Error) -> bool {
    !matches!(err, ureq::Error::StatusCode(_))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn vpn_aliases_require_a_builtin_tls_service() {
        for url in [
            "api.lotsofsounds.com:443",
            "huggingface.co:443",
            "cas-bridge.xethub.hf.co:443",
            "spliceproduction.s3.us-west-1.amazonaws.com:443",
        ] {
            assert!(fixed_service(url));
        }
        for url in [
            "huggingface.co:80",
            "huggingface.co.example:443",
            "example.org:443",
            "localhost:443",
            "sub.amazonaws.com.evil.invalid:443",
        ] {
            assert!(!fixed_service(url));
        }
        for v in ["198.18.0.55:443", "[2001:2::ff]:443"] {
            let addr = v.parse::<SocketAddr>().unwrap();
            assert!(provider_alias(addr.ip()));
            assert!(checked(vec![addr], false).is_err());
        }
    }
    #[test]
    fn pinned_agents_ignore_environment_proxies() {
        // ureq 3 would otherwise route through HTTP(S)_PROXY from the
        // environment and hand the proxy host to the pinning resolver.
        let agent = ureq_agent(resolve, true, 0, 8, 22, 0, None);
        assert!(agent.config().proxy().is_none());
    }

    #[test]
    fn local_models_and_remote_services_stay_separate() {
        for addr in ["127.0.0.1:80", "[::1]:80", "[::ffff:127.0.0.1]:8080"] {
            let ip = addr.parse::<SocketAddr>().unwrap();
            assert!(checked(vec![ip], true).is_ok());
            assert!(checked(vec![ip], false).is_err());
        }
        let remote = "1.1.1.1:443".parse::<SocketAddr>().unwrap();
        assert_eq!(checked(vec![remote], false).unwrap(), vec![remote]);
        assert!(checked(vec![remote], true).is_err());
        assert!(checked(vec![], false).is_err());
        for addr in [
            "192.168.0.2:80",
            "10.0.0.1:443",
            "169.254.1.1:80",
            "100.64.0.3:80",
            "224.0.0.2:80",
            "0.0.0.0:80",
            "[::ffff:10.0.0.9]:80",
            "[fc00::1]:8080",
            "[fe80::1]:80",
        ] {
            let ip = addr.parse::<SocketAddr>().unwrap();
            assert!(checked(vec![remote, ip], false).is_err(), "{addr}");
            assert!(checked(vec![ip], true).is_err());
        }
    }
}
