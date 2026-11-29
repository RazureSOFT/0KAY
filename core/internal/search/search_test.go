package search

import (
	"context"
	"testing"
)

func TestStripTagsAndTerms(t *testing.T) {
	if got := stripTags("<b>Hello</b> &amp; <i>world</i>"); got != "Hello & world" {
		t.Fatalf("stripTags = %q", got)
	}
	terms := queryTerms("How to deploy a Go service, with Docker")
	want := []string{"deploy", "go", "service", "docker"}
	if len(terms) != len(want) {
		t.Fatalf("terms = %v, want %v", terms, want)
	}
	for i := range want {
		if terms[i] != want[i] {
			t.Fatalf("terms = %v, want %v", terms, want)
		}
	}
}

func TestAnchorMatchAndScore(t *testing.T) {
	terms := queryTerms("go concurrency")
	if !anchorMatch("learning go concurrency patterns", terms) {
		t.Fatal("expected anchor match")
	}
	if anchorMatch("python asyncio tutorial", terms) {
		t.Fatal("expected anchor miss")
	}
	if anchorMatch("anything", queryTerms("the and of")) != true {
		t.Fatal("stopword-only query should pass everything")
	}
	if got := Score("go concurrency in practice", "go concurrency"); got != 2 {
		t.Fatalf("Score = %d, want 2", got)
	}
}

func TestNormalizeEngine(t *testing.T) {
	if normalizeEngine("bing") != "bing" {
		t.Fatal("bing should stay")
	}
	if normalizeEngine("nonsense") != "cnbing" {
		t.Fatal("unknown engine -> cnbing default")
	}
}

// The package lookup exists because a name-shaped query is what the HTML engines answer worst:
// "razureink" came back as pages about Riemann, a video site and a forum. These cases pin the
// two decisions that matter — a single token is looked up, a phrase is refused rather than
// fuzzy-matched — so a later change cannot quietly turn this back into a web search.
func TestPackageSearchGatesOnIdentifierShape(t *testing.T) {
	out, errs := PackageSearch(context.Background(), "", 10)
	if len(out) != 0 || len(errs) == 0 {
		t.Fatalf("empty query should be refused, got out=%v errs=%v", out, errs)
	}
	// A phrase is not an identifier. Returning fuzzy registry matches for one would look
	// authoritative and be wrong, so it is refused with a reason instead.
	out, errs = PackageSearch(context.Background(), "razure ink", 10)
	if len(out) != 0 {
		t.Fatalf("a phrase must not be looked up as a package name, got %v", out)
	}
	if len(errs) == 0 {
		t.Fatal("a phrase should come back with a reason, not silence")
	}
}

// Every source is a real one: a name that resolves must reach it through the engine fan-out.
func TestAPISourcesAreRegistered(t *testing.T) {
	for _, name := range []string{"hn", "stackoverflow", "wikipedia"} {
		found := false
		for _, engine := range Engines {
			if engine == name {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("%s is not in the engine list, so Search never asks it", name)
		}
	}
}
