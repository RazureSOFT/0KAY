package search

import (
	"context"
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// JSON sources, alongside the HTML engines.
//
// The HTML engines are what search looks like when it works, and they are also the most
// fragile thing here: every one of them can decide to serve a JS shell, a consent page or a
// redirect, and the parser that was written against last month's markup returns nothing. That
// failure is silent — it reads as "the web has nothing", which is the wrong conclusion.
//
// These sources are APIs. They have a documented response shape, they do not change it to
// defeat scrapers, and they cover the ground a general engine covers poorly: a technical
// discussion (Hacker News), an answered question (Stack Exchange), an encyclopedia entry
// (Wikipedia). They are asked in parallel with the HTML engines, so a query gets whatever any
// of them can answer.

// fetchHackerNews asks the Algolia index over Hacker News. It is good at exactly the thing the
// general engines get wrong: a project, a library or an incident that people discussed.
func fetchHackerNews(ctx context.Context, query string, limit int) ([]Result, error) {
	status, body, err := jsonGet(ctx, "https://hn.algolia.com/api/v1/search?query="+url.QueryEscape(query)+"&hitsPerPage="+strconv.Itoa(minInt(limit, 10)), "")
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("hacker news returned %d", status)
	}
	var payload struct {
		Hits []struct {
			Title       string `json:"title"`
			StoryTitle  string `json:"story_title"`
			URL         string `json:"url"`
			StoryURL    string `json:"story_url"`
			ObjectID    string `json:"objectID"`
			Points      int    `json:"points"`
			NumComments int    `json:"num_comments"`
		} `json:"hits"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, err
	}
	out := make([]Result, 0, len(payload.Hits))
	for _, hit := range payload.Hits {
		title := firstNonEmpty(hit.Title, hit.StoryTitle)
		if title == "" {
			continue
		}
		link := firstNonEmpty(hit.URL, hit.StoryURL, "https://news.ycombinator.com/item?id="+hit.ObjectID)
		out = append(out, Result{
			Title:   title,
			URL:     link,
			Snippet: fmt.Sprintf("Hacker News discussion: %d points, %d comments", hit.Points, hit.NumComments),
			Engine:  "hn",
		})
	}
	return out, nil
}

// fetchStackExchange asks Stack Overflow. For a programming question this is more likely to
// hold the answer than a general engine, and the snippet says whether anyone accepted one.
func fetchStackExchange(ctx context.Context, query string, limit int) ([]Result, error) {
	endpoint := "https://api.stackexchange.com/2.3/search/advanced?" + url.Values{
		"order":    {"desc"},
		"sort":     {"relevance"},
		"q":        {query},
		"site":     {"stackoverflow"},
		"pagesize": {strconv.Itoa(minInt(limit, 10))},
		"filter":   {"default"},
	}.Encode()
	status, body, err := jsonGet(ctx, endpoint, "")
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("stackexchange returned %d", status)
	}
	var payload struct {
		Items []struct {
			Title       string `json:"title"`
			Link        string `json:"link"`
			IsAnswered  bool   `json:"is_answered"`
			Score       int    `json:"score"`
			AnswerCount int    `json:"answer_count"`
			AcceptedID  int    `json:"accepted_answer_id"`
		} `json:"items"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, err
	}
	out := make([]Result, 0, len(payload.Items))
	for _, item := range payload.Items {
		if item.Link == "" {
			continue
		}
		state := "no accepted answer"
		if item.AcceptedID > 0 {
			state = "accepted answer"
		} else if item.IsAnswered {
			state = "answered"
		}
		out = append(out, Result{
			Title:   decodeEntities(item.Title),
			URL:     item.Link,
			Snippet: fmt.Sprintf("Stack Overflow: %d answers, %d votes, %s", item.AnswerCount, item.Score, state),
			Engine:  "stackoverflow",
		})
	}
	return out, nil
}

// fetchWikipedia asks the encyclopedia. It is the one source that reliably has an entry for a
// proper noun, which is what a name-shaped query often is.
func fetchWikipedia(ctx context.Context, query string, limit int) ([]Result, error) {
	endpoint := "https://en.wikipedia.org/w/api.php?" + url.Values{
		"action":    {"opensearch"},
		"search":    {query},
		"limit":     {strconv.Itoa(minInt(limit, 8))},
		"format":    {"json"},
		"redirects": {"resolve"},
	}.Encode()
	status, body, err := jsonGet(ctx, endpoint, "")
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("wikipedia returned %d", status)
	}
	// opensearch answers with a positional array: [query, titles, descriptions, urls].
	var tuple []json.RawMessage
	if err := json.Unmarshal(body, &tuple); err != nil || len(tuple) < 4 {
		return nil, nil
	}
	var titles, descriptions, urls []string
	_ = json.Unmarshal(tuple[1], &titles)
	_ = json.Unmarshal(tuple[2], &descriptions)
	_ = json.Unmarshal(tuple[3], &urls)
	out := make([]Result, 0, len(titles))
	for i, title := range titles {
		if i >= len(urls) || urls[i] == "" {
			continue
		}
		snippet := ""
		if i < len(descriptions) {
			snippet = descriptions[i]
		}
		out = append(out, Result{Title: title, URL: urls[i], Snippet: snippet, Engine: "wikipedia"})
	}
	return out, nil
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// decodeEntities handles the few entities Stack Exchange leaves in titles.
func decodeEntities(value string) string {
	replacer := strings.NewReplacer(
		"&quot;", `"`, "&#39;", "'", "&amp;", "&", "&lt;", "<", "&gt;", ">",
	)
	return html.UnescapeString(replacer.Replace(value))
}
