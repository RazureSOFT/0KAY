package netguard

import "testing"

// Review pass: the proxy exemption must not become a general loopback hole.
func TestExemptionBoundaries(t *testing.T) {
	// A literal loopback address is not a proxy scenario — still refused.
	if err := CheckURL("http://127.0.0.1:3000/x", true); err == nil {
		t.Error("literal 127.0.0.1 must stay refused")
	}
	if err := CheckURL("http://[::1]:3000/x", true); err == nil {
		t.Error("literal ::1 must stay refused")
	}
	// Cloud metadata endpoints must stay refused regardless.
	if err := CheckURL("http://169.254.169.254/latest/meta-data/", true); err == nil {
		t.Error("metadata IP must stay refused")
	}
	if BlockedHost("metadata.google.internal") == false {
		t.Error("metadata host must stay blocked")
	}
	// A name resolving to a private (non-loopback) range is not a proxy either.
	if err := CheckURL("http://192.168.1.1/", true); err == nil {
		t.Error("private address must stay refused")
	}
}
