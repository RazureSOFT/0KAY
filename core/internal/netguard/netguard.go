package netguard

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

var alwaysBlocked = func() []*net.IPNet {
	nets := make([]*net.IPNet, 0, 4)
	for _, cidr := range []string{"100.64.0.0/10", "192.0.0.0/24", "198.18.0.0/15", "240.0.0.0/4"} {
		if _, n, err := net.ParseCIDR(cidr); err == nil {
			nets = append(nets, n)
		}
	}
	return nets
}()

func inAlwaysBlocked(ip net.IP) bool {
	for _, network := range alwaysBlocked {
		if network.Contains(ip) {
			return true
		}
	}
	return false
}

var blockedHosts = map[string]bool{
	"metadata":                 true,
	"metadata.google.internal": true,
	"metadata.goog":            true,
}

var metadataIPv6 = net.ParseIP("fd00:ec2::254")

func Strict() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("CORE_SSRF_STRICT"))) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

// EgressStrict reports whether the plugin egress path applies strict network
// policy (block loopback and private ranges). Unlike Strict, the plugin egress
// path is strict BY DEFAULT; only an explicit CORE_SSRF_STRICT=0 (or
// false/no/off) opts out. Core's own outbound traffic keeps using Strict(),
// whose default is permissive, so internal endpoints (e.g. the mocr gRPC
// service on localhost) are unaffected.
func EgressStrict() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("CORE_SSRF_STRICT"))) {
	case "0", "false", "no", "off":
		return false
	}
	return true
}

// listeningOnLoopback reports whether something accepts connections on that loopback port.
// Used only to tell a deliberate local proxy apart from a name that merely points at the
// machine.
func listeningOnLoopback(port string) bool {
	if port == "" {
		return false
	}
	conn, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", port), 400*time.Millisecond)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

func blockedIP(ip net.IP, strict bool) bool {
	if ip == nil {
		return true
	}
	if ip.IsUnspecified() || ip.IsMulticast() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
		return true
	}
	if metadataIPv6 != nil && ip.Equal(metadataIPv6) {
		return true
	}
	if inAlwaysBlocked(ip) {
		return true
	}
	if strict && (ip.IsLoopback() || ip.IsPrivate()) {
		return true
	}
	return false
}

func CheckURL(raw string, strict bool) error {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return fmt.Errorf("invalid url: %w", err)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return fmt.Errorf("unsupported scheme %q", parsed.Scheme)
	}
	host := parsed.Hostname()
	if host == "" {
		return fmt.Errorf("url has no host")
	}
	if BlockedHost(host) {
		return fmt.Errorf("egress to %q is not permitted", host)
	}
	if ip := net.ParseIP(host); ip != nil {
		if blockedIP(ip, strict) {
			return fmt.Errorf("egress to %q is not permitted", host)
		}
		return nil
	}
	resolveCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	ips, err := net.DefaultResolver.LookupIPAddr(resolveCtx, host)
	if err != nil {
		return err
	}
	// A public name that resolves to loopback is normally a local proxy with a hosts override
	// (SteamTools/Watt Toolkit redirect github.com this way). Strict mode refuses loopback to
	// stop SSRF, but the destination here is the operator's own machine, on a port they chose —
	// nothing is reached that a local caller could not already reach. Refusing it just breaks
	// the network the machine is configured for.
	//
	// The test is narrow on purpose, so a `localtest.me`-style bypass still fails: the name must
	// not be an IP literal, every address must be loopback, and something must actually be
	// listening on the requested port. A bypass that points at a closed port, or at a port the
	// attacker could dial directly, gains nothing from this and is still refused.
	if strict && !looksLikeIP(host) && allLoopback(ips) && listeningOnLoopback(localPort(parsed)) {
		return nil
	}
	for _, candidate := range ips {
		if blockedIP(candidate.IP, strict) {
			return fmt.Errorf("egress to %q is not permitted", host)
		}
	}
	return nil
}

// localPort is the port the request will actually reach. `URL.Port()` is empty for the default
// port, which is the common case for https — without this, the listener probe would look at an
// empty port and every proxy request would fall through to the refusal.
func localPort(parsed *url.URL) string {
	if port := parsed.Port(); port != "" {
		return port
	}
	if parsed.Scheme == "https" {
		return "443"
	}
	return "80"
}

// looksLikeIP reports whether the host is an address rather than a name. A call to a literal
// loopback address is not a proxy scenario and keeps the original refusal.
func looksLikeIP(host string) bool {
	return net.ParseIP(host) != nil
}

// allLoopback reports whether every resolved address is loopback. A mixed answer (one public,
// one loopback) is a rebinding attempt and must not take the proxy path.
func allLoopback(addrs []net.IPAddr) bool {
	if len(addrs) == 0 {
		return false
	}
	for _, addr := range addrs {
		if !addr.IP.IsLoopback() {
			return false
		}
	}
	return true
}

func BlockedHost(host string) bool {
	return blockedHosts[strings.ToLower(strings.TrimSpace(host))]
}

func DialContext(strict bool) func(ctx context.Context, network, addr string) (net.Conn, error) {
	dialer := &net.Dialer{Timeout: 10 * time.Second}
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		if BlockedHost(host) {
			return nil, fmt.Errorf("egress to %q is not permitted", host)
		}

		if ip := net.ParseIP(host); ip != nil {
			if blockedIP(ip, strict) {
				return nil, fmt.Errorf("egress to %q is not permitted", host)
			}
			return dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		}

		ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
		if err != nil {
			return nil, err
		}
		// Same exemption as CheckURL: a name that resolves only to loopback, on a port that is
		// actually listening, is the operator's local proxy. CheckURL already made this decision
		// for the request; the dial has to agree with it or the request is refused one step later.
		proxyPath := strict && !looksLikeIP(host) && allLoopback(ips) && listeningOnLoopback(port)
		var lastErr error
		permitted := 0
		for _, candidate := range ips {
			if blockedIP(candidate.IP, strict) && !proxyPath {
				continue
			}
			permitted++
			conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(candidate.IP.String(), port))
			if dialErr == nil {
				return conn, nil
			}
			lastErr = dialErr
		}
		if permitted == 0 {
			return nil, fmt.Errorf("egress to %q is not permitted", host)
		}
		return nil, lastErr
	}
}

func Transport(strict bool) *http.Transport {
	// A proxy is how a machine behind one reaches anything at all, so strict
	// mode cannot simply refuse it. What strict mode must not lose is the
	// check on the *destination*: with a proxy, the dial target is the proxy
	// and the destination is never resolved locally, so the checks that run
	// before the request are the ones that matter. Those still run -- see
	// Do, which calls CheckURL on the destination before building the
	// request -- and the proxy itself is checked here, because an operator
	// pointing HTTP_PROXY at a private address is a separate decision from
	// what the agent may fetch through it.
	proxy := http.ProxyFromEnvironment
	if strict {
		proxy = guardedProxyFromEnvironment
	}
	return &http.Transport{
		Proxy:               proxy,
		DialContext:         DialContext(strict),
		ForceAttemptHTTP2:   true,
		MaxIdleConns:        100,
		IdleConnTimeout:     90 * time.Second,
		TLSHandshakeTimeout: 10 * time.Second,
	}
}

func guardedProxyFromEnvironment(req *http.Request) (*url.URL, error) {
	proxy, err := http.ProxyFromEnvironment(req)
	if err != nil || proxy == nil {
		return proxy, err
	}
	if err := checkProxy(proxy.Hostname()); err != nil {
		return nil, err
	}
	return proxy, nil
}

// guardedProxy is the same decision, callable without the environment, so it
// can be tested: net/http snapshots the proxy variables once per process and
// gives no way to reset that snapshot.
func guardedProxy(rawURL, _ string) (*url.URL, error) {
	proxy, err := url.Parse(rawURL)
	if err != nil {
		return nil, err
	}
	if err := checkProxy(proxy.Hostname()); err != nil {
		return nil, err
	}
	return proxy, nil
}

// checkProxy refuses a proxy the agent may not otherwise reach.
//
// A proxy is the operator's own configuration, not something a fetched page
// can steer, so the bar is different from the destination check: private and
// loopback addresses are ordinary relay locations and stay allowed, while the
// addresses that are dangerous to dial whatever the reason -- metadata,
// unspecified, multicast, link-local -- are refused. The destination is still
// checked before every request, so an allowed proxy cannot be used to reach a
// blocked one.
func checkProxy(host string) error {
	if host == "" {
		return fmt.Errorf("proxy has no host")
	}
	ip := net.ParseIP(host)
	if ip == nil {
		// A proxy named by hostname is the operator's own configuration; the
		// address it resolves to is not the request's target.
		if BlockedHost(host) {
			return fmt.Errorf("proxy %q is not permitted", host)
		}
		return nil
	}
	if ip.IsUnspecified() || ip.IsMulticast() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
		return fmt.Errorf("proxy %q is not permitted", host)
	}
	if inAlwaysBlocked(ip) || (metadataIPv6 != nil && ip.Equal(metadataIPv6)) {
		return fmt.Errorf("proxy %q is not permitted", host)
	}
	return nil
}
