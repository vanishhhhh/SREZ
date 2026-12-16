// Package providerhttp pins an approved provider host to its checked public addresses.
package providerhttp

import (
	"context"
	"errors"
	"net"
	"net/netip"
)

var nonPublicAddresses = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.31.196.0/24"),
	netip.MustParsePrefix("192.52.193.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("192.175.48.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("2620:4f:8000::/48"),
	netip.MustParsePrefix("3fff::/20"),
}
var globalIPv6 = netip.MustParsePrefix("2000::/3")

func publicAddresses(addresses []netip.Addr) bool {
	if len(addresses) == 0 || len(addresses) > 32 {
		return false
	}
	for _, addr := range addresses {
		if addr.Zone() != "" {
			return false
		}
		addr = addr.Unmap()
		if !addr.IsGlobalUnicast() || addr.IsPrivate() || (addr.Is6() && !globalIPv6.Contains(addr)) {
			return false
		}
		for _, prefix := range nonPublicAddresses {
			if prefix.Contains(addr) {
				return false
			}
		}
	}
	return true
}

var ErrDestination = errors.New("provider destination rejected")

func DialResolved(ctx context.Context, host string,
	lookup func(context.Context, string, string) ([]netip.Addr, error),
	dial func(context.Context, string, string) (net.Conn, error),
) (net.Conn, error) {
	addresses, err := lookup(ctx, "ip", host+".")
	if err != nil {
		return nil, err
	}
	if !publicAddresses(addresses) {
		return nil, ErrDestination
	}
	for _, addr := range addresses {
		conn, err := dial(ctx, "tcp", net.JoinHostPort(addr.Unmap().String(), "443"))
		if err == nil {
			return conn, nil
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return nil, ErrDestination
}
