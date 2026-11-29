package search

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

// PackageSearch looks a name up in the registries where a name is the primary key.
//
// Why this exists next to the web engines: a handle, a package name or a module path is a
// string with almost no linguistic signal, and the engines are built for language. A query like
// "razureink" came back as pages about Riemann, 腾讯视频 and Fandom — not because the engines were
// broken, but because the word carries nothing they can match, so they serve their guess for
// what it might have been a typo of. The registries have no such problem: the name either exists
// there or it does not, and the answer is one request.
//
// Nothing is inferred. A 404 from PyPI is reported as "not found there", never as "does not
// exist"; a registry that could not be reached is reported as unreachable, because the two mean
// opposite things and a caller deciding whether a name is taken needs to tell them apart.
func PackageSearch(ctx context.Context, query string, limit int) ([]Result, []string) {
	name := strings.TrimSpace(query)
	if name == "" {
		return nil, []string{"empty query"}
	}
	if limit <= 0 || limit > 20 {
		limit = 12
	}
	// A name with whitespace is a phrase, not an identifier. Registries would answer it with a
	// fuzzy match that looks authoritative and is not.
	if strings.ContainsAny(name, " \t\n") {
		return nil, []string{"not an identifier: a package or user lookup needs a single token"}
	}
	out, errs := runSources(ctx, name, limit, []source{
		{"github", fetchGitHub},
		{"npm", fetchNPM},
		{"pypi", fetchPyPI},
		{"crates", fetchCrates},
		{"gitlab", fetchGitLab},
	})
	if out == nil {
		out = []Result{}
	}
	return out, errs
}

// jsonGet fetches a JSON document with the headers the registries expect.
func jsonGet(ctx context.Context, rawURL, acceptLang string) (int, []byte, error) {
	req, err := http.NewRequest(http.MethodGet, rawURL, nil)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "0kay-search/1.0 (+https://localhost)")
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, body, nil
}

// fetchGitHub answers the question the web engines were failing: is this a GitHub account or
// repository. It asks for the exact name first (one request, unambiguous) and only falls back to
// search when that 404s, so an exact hit is never buried under fuzzy matches.
func fetchGitHub(ctx context.Context, name string, limit int) ([]Result, error) {
	type user struct {
		Login string `json:"login"`
		Name  string `json:"name"`
		Bio   string `json:"bio"`
		Repos int    `json:"public_repos"`
		HTML  string `json:"html_url"`
	}
	out := make([]Result, 0, 4)
	status, body, err := jsonGet(ctx, "https://api.github.com/users/"+url.PathEscape(name), "")
	if err != nil {
		return nil, err
	}
	if status == http.StatusOK {
		var u user
		if json.Unmarshal(body, &u) == nil && u.Login != "" {
			snippet := strings.TrimSpace(u.Bio)
			if snippet == "" {
				snippet = fmt.Sprintf("%d public repositories", u.Repos)
			}
			out = append(out, Result{
				Title:   "GitHub account: " + u.Login + orSuffix(u.Name, " ("+u.Name+")"),
				URL:     u.HTML,
				Snippet: snippet,
				Engine:  "github",
			})
		}
	}
	// A repository of the same name, which is a different thing from an account.
	if status, body, err = jsonGet(ctx, "https://api.github.com/repos/"+url.PathEscape(name), ""); err == nil && status == http.StatusOK {
		var r struct {
			FullName    string `json:"full_name"`
			Description string `json:"description"`
			Stars       int    `json:"stargazers_count"`
			HTML        string `json:"html_url"`
		}
		if json.Unmarshal(body, &r) == nil && r.FullName != "" {
			out = append(out, Result{
				Title:   "GitHub repository: " + r.FullName,
				URL:     r.HTML,
				Snippet: fmt.Sprintf("%s (%d stars)", strings.TrimSpace(r.Description), r.Stars),
				Engine:  "github",
			})
		}
	}
	if len(out) > 0 {
		return out, nil
	}
	// Nothing exact. Report the search rather than guessing, and let the caller see it found
	// nothing rather than a fabricated hit.
	status, body, err = jsonGet(ctx, "https://api.github.com/search/users?q="+url.QueryEscape(name), "")
	if err != nil {
		return nil, err
	}
	if status == http.StatusOK {
		var sr struct {
			Total int `json:"total_count"`
			Items []struct {
				Login string `json:"login"`
				HTML  string `json:"html_url"`
			} `json:"items"`
		}
		if json.Unmarshal(body, &sr) == nil {
			for i, item := range sr.Items {
				if i >= 3 {
					break
				}
				out = append(out, Result{
					Title:   "GitHub account (partial match): " + item.Login,
					URL:     item.HTML,
					Snippet: fmt.Sprintf("one of %d accounts matching %q", sr.Total, name),
					Engine:  "github",
				})
			}
		}
	}
	return out, nil
}

func fetchNPM(ctx context.Context, name string, limit int) ([]Result, error) {
	status, body, err := jsonGet(ctx, "https://registry.npmjs.org/-/v1/search?text="+url.QueryEscape(name)+"&size=5", "")
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("npm returned %d", status)
	}
	var payload struct {
		Objects []struct {
			Pkg struct {
				Name        string `json:"name"`
				Description string `json:"description"`
				Version     string `json:"version"`
				Links       struct {
					NPM string `json:"npm"`
				} `json:"links"`
			} `json:"package"`
		} `json:"objects"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, err
	}
	out := make([]Result, 0, len(payload.Objects))
	for _, obj := range payload.Objects {
		if obj.Pkg.Name == "" {
			continue
		}
		link := obj.Pkg.Links.NPM
		if link == "" {
			link = "https://www.npmjs.com/package/" + obj.Pkg.Name
		}
		out = append(out, Result{
			Title:   "npm: " + obj.Pkg.Name + " " + obj.Pkg.Version,
			URL:     link,
			Snippet: strings.TrimSpace(obj.Pkg.Description),
			Engine:  "npm",
		})
	}
	return out, nil
}

func fetchPyPI(ctx context.Context, name string, limit int) ([]Result, error) {
	status, body, err := jsonGet(ctx, "https://pypi.org/pypi/"+url.PathEscape(name)+"/json", "")
	if err != nil {
		return nil, err
	}
	// 404 is an answer: the name is not registered there. It is reported as an absence of
	// results, not as an error, because that is what it means.
	if status == http.StatusNotFound {
		return nil, nil
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("pypi returned %d", status)
	}
	var payload struct {
		Info struct {
			Name    string `json:"name"`
			Version string `json:"version"`
			Summary string `json:"summary"`
			Home    string `json:"home_page"`
		} `json:"info"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, err
	}
	if payload.Info.Name == "" {
		return nil, nil
	}
	home := payload.Info.Home
	if home == "" {
		home = "https://pypi.org/project/" + payload.Info.Name + "/"
	}
	return []Result{{
		Title:   "PyPI: " + payload.Info.Name + " " + payload.Info.Version,
		URL:     home,
		Snippet: strings.TrimSpace(payload.Info.Summary),
		Engine:  "pypi",
	}}, nil
}

func fetchCrates(ctx context.Context, name string, limit int) ([]Result, error) {
	status, body, err := jsonGet(ctx, "https://crates.io/api/v1/crates?q="+url.QueryEscape(name)+"&per_page=5", "")
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("crates.io returned %d", status)
	}
	var payload struct {
		Crates []struct {
			Name        string `json:"name"`
			Description string `json:"description"`
			MaxVersion  string `json:"max_version"`
			Downloads   int    `json:"downloads"`
		} `json:"crates"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, err
	}
	out := make([]Result, 0, len(payload.Crates))
	for _, c := range payload.Crates {
		if c.Name == "" {
			continue
		}
		out = append(out, Result{
			Title:   "crates.io: " + c.Name + " " + c.MaxVersion,
			URL:     "https://crates.io/crates/" + c.Name,
			Snippet: fmt.Sprintf("%s (%d downloads)", strings.TrimSpace(c.Description), c.Downloads),
			Engine:  "crates",
		})
	}
	return out, nil
}

func fetchGitLab(ctx context.Context, name string, limit int) ([]Result, error) {
	status, body, err := jsonGet(ctx, "https://gitlab.com/api/v4/users?username="+url.QueryEscape(name), "")
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("gitlab returned %d", status)
	}
	var users []struct {
		Username string `json:"username"`
		Name     string `json:"name"`
		WebURL   string `json:"web_url"`
	}
	if err := json.Unmarshal(body, &users); err != nil {
		return nil, err
	}
	out := make([]Result, 0, len(users))
	for _, u := range users {
		out = append(out, Result{
			Title:   "GitLab account: " + u.Username,
			URL:     u.WebURL,
			Snippet: strings.TrimSpace(u.Name),
			Engine:  "gitlab",
		})
	}
	return out, nil
}

func orSuffix(value, suffix string) string {
	if strings.TrimSpace(value) == "" {
		return ""
	}
	return suffix
}
