package gateway

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode"

	"0kay/core/internal/pairing"
	"0kay/core/internal/server"
	agentv1 "0kay/gen/agent/v1"
	lifev1 "0kay/gen/life/v1"
	mocrv1 "0kay/gen/mocr/v1"
)

const compactionSystemPrompt = `You maintain a structured handoff summary of an ongoing agent session so work can continue after the raw transcript is dropped. Rewrite it using EXACTLY these Markdown sections, in order, keeping every section:
## Objective
## Important Details
## Work State
## Next Move
## Relevant Files

Rules:
- Objective: the current goal and what done means.
- Important Details: durable facts, decisions, constraints, paths, IDs and answered questions. Never include secrets.
- Work State: group as Completed / Active / Blocked. Report only observed results; never invent success.
- Next Move: the concrete immediate next step(s).
- Relevant Files: file:line references needed to continue.
- Carry the prior summary forward and never drop early facts.
- Start directly with "## Objective"; no preamble; never restate these instructions.
- Be terse and factual; if a section has nothing, write 无. Write in the conversation's language.`

func autoCompactTokens() int {
	if value, err := strconv.Atoi(strings.TrimSpace(os.Getenv("AGENT_AUTOCOMPACT_TOKENS"))); err == nil && value > 0 {
		return value
	}
	return 48000
}

func estimateTextTokens(text string) int {
	ascii, wide := 0, 0
	for _, r := range text {
		if r < 128 {
			ascii++
		} else {
			wide++
		}
	}
	return ascii/4 + wide
}

// sessionContextTokens estimates the session content that is actually in play:
// only the agent turns recorded after the most recent done compaction plus
// that compaction's summary. Turns already folded away by the compaction no
// longer occupy model context (mirrors server.AgentSessionPrompt folding).
func (g *Gateway) sessionContextTokens(sessionID string) int {
	if g.localCore == nil {
		return 0
	}
	// SessionTasks is ordered newest first.
	total := 0
	for _, task := range g.localCore.SessionTasks(sessionID) {
		state, _ := task["state"].(string)
		if task["kind"] == "compact" {
			if state != "done" {
				continue
			}
			result, _ := task["result"].(string)
			return total + estimateTextTokens(result)
		}
		if state != "done" || task["kind"] != "agent" {
			continue
		}
		prompt, _ := task["prompt"].(string)
		result, _ := task["result"].(string)
		total += estimateTextTokens(prompt) + estimateTextTokens(result)
	}
	return total
}

func (g *Gateway) autoCompactAsync(sessionID, modelID string) {
	if g.localCore == nil || sessionID == "" {
		return
	}
	go func() {
		deadline := time.Now().Add(10 * time.Minute)
		for time.Now().Before(deadline) && g.sessionBusy(sessionID) {
			time.Sleep(time.Second)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
		defer cancel()
		if _, err := g.compactSession(ctx, sessionID, modelID); err != nil {
			fmt.Printf("[agent] auto-compact skipped for %s: %v\n", sessionID, err)
		}
	}()
}

func (g *Gateway) sessionBusy(sessionID string) bool {
	for _, task := range g.localCore.SessionTasks(sessionID) {
		if task["state"] == "running" || task["state"] == "pending" {
			return true
		}
	}
	return false
}

func transcriptFromHistory(history []map[string]string) string {
	var b strings.Builder
	for _, m := range history {
		b.WriteString(m["role"])
		b.WriteString(": ")
		b.WriteString(m["content"])
		b.WriteString("\n\n")
	}
	return strings.TrimSpace(b.String())
}

func (g *Gateway) compactSession(ctx context.Context, sessionID, modelID string) (string, error) {
	if g.localCore == nil || !g.localCore.HasAgentSession(sessionID) {
		return "", fmt.Errorf("invalid session")
	}
	tasks := g.localCore.SessionTasks(sessionID)
	for _, task := range tasks {
		if task["state"] == "running" || task["state"] == "pending" {
			return "", fmt.Errorf("wait for active work to finish")
		}
	}
	history := []map[string]string{}
	foldedIDs := []string{}
	fromID, toID := "", ""
	// SessionTasks is ordered newest first: walk backwards in time,
	// prepending turns so history stays chronological. At the most recent
	// done compaction everything older was already folded into its summary,
	// so stop there instead of feeding already-folded turns back into the
	// compaction input.
	for _, task := range tasks {
		state, _ := task["state"].(string)
		if task["kind"] == "compact" && state == "done" {
			summary := map[string]string{"role": "system", "content": fmt.Sprint(task["result"])}
			history = append([]map[string]string{summary}, history...)
			break
		}
		if task["kind"] != "agent" {
			continue
		}
		prompt, _ := task["prompt"].(string)
		result, _ := task["result"].(string)
		failure, _ := task["error"].(string)
		turn := []map[string]string{
			{"role": "user", "content": prompt},
			{"role": "assistant", "content": result + "\n" + failure},
		}
		history = append(turn, history...)
		if id, _ := task["task_id"].(string); id != "" {
			if toID == "" {
				toID = id
			}
			fromID = id
			foldedIDs = append([]string{id}, foldedIDs...)
		}
	}
	if len(history) == 0 {
		return "", fmt.Errorf("no conversation to compact")
	}
	transcript := transcriptFromHistory(history)

	id := fmt.Sprintf("compact:%d", time.Now().UnixNano())
	args, _ := json.Marshal(map[string]any{"model": strings.TrimSpace(modelID), "from": fromID, "to": toID, "ids": foldedIDs})
	event := server.TaskEvent{TaskID: id, SessionID: sessionID, CallerID: "webui", Kind: "compact", Prompt: "/compact", State: "running", Args: string(args)}
	if err := g.localCore.RecordTask(event); err != nil {
		return "", err
	}

	summary, err := g.summarizeSession(ctx, modelID, history, transcript)
	if err != nil {
		event.State = "failed"
		event.Error = err.Error()
		_ = g.localCore.RecordTask(event)
		return "", err
	}
	summary = strings.TrimSpace(summary)
	if summary == "" {
		event.State = "failed"
		event.Error = "empty compaction summary"
		_ = g.localCore.RecordTask(event)
		return "", fmt.Errorf("empty compaction summary")
	}
	event.State = "done"
	event.Result = summary
	if err := g.localCore.RecordTask(event); err != nil {
		return "", err
	}
	return summary, nil
}

func (g *Gateway) summarizeSession(ctx context.Context, modelID string, history []map[string]string, transcript string) (string, error) {
	if g.providerStore != nil {
		if provider, baseURL, apiKey, resolved, ok := g.providerStore.ResolveModel(modelID); ok && apiKey != "" && baseURL != "" {
			text, err := g.generateViaMocr(ctx, resolved, provider, baseURL, apiKey, compactionSystemPrompt, "Conversation transcript:\n"+transcript)
			if err == nil && strings.TrimSpace(text) != "" {
				return text, nil
			}
		}
	}
	return g.summarizeViaLIFE(ctx, history)
}

func (g *Gateway) generateViaMocr(ctx context.Context, modelID, provider, baseURL, apiKey, systemPrompt, userPrompt string) (string, error) {
	addr := strings.TrimSpace(os.Getenv("MOCR_ADDRESS"))
	if addr == "" {
		addr = "127.0.0.1:50052"
	}
	conn, err := g.dial(addr)
	if err != nil {
		return "", err
	}
	stream, err := mocrv1.NewMocrServiceClient(conn).Generate(ctx, &mocrv1.GenerateRequest{
		ModelId:      modelID,
		Provider:     provider,
		BaseUrl:      baseURL,
		ApiKey:       apiKey,
		SystemPrompt: systemPrompt,
		MaxTokens:    2048,
		Stream:       true,
		Messages:     []*mocrv1.Message{{Role: "user", Content: userPrompt}},
	})
	if err != nil {
		return "", err
	}
	var out strings.Builder
	for {
		resp, err := stream.Recv()
		if err == io.EOF {
			break
		}
		if err != nil {
			return out.String(), err
		}
		if resp.Chunk != "" {
			out.WriteString(resp.Chunk)
		}
		if resp.Done {
			if resp.Text != "" {
				return resp.Text, nil
			}
			break
		}
	}
	return out.String(), nil
}

func (g *Gateway) summarizeViaLIFE(ctx context.Context, history []map[string]string) (string, error) {
	lifes := g.registry.GetPluginsByCapability("life")
	if len(lifes) == 0 {
		return "", fmt.Errorf("LIFE unavailable and no model credentials for compaction")
	}
	conn, err := g.lifeDial(lifes[0])
	if err != nil {
		return "", err
	}
	data, _ := json.Marshal(history)
	resp, err := lifev1.NewLifeServiceClient(conn).CompactConversation(ctx, &lifev1.CompactConversationRequest{HistoryJson: string(data)})
	if err != nil {
		return "", err
	}
	if !resp.GetOk() {
		return "", fmt.Errorf("%s", resp.GetError())
	}
	return resp.GetSummary(), nil
}

func (g *Gateway) compactBlocks(sessionID string) []map[string]any {
	if g.localCore == nil {
		return nil
	}
	out := []map[string]any{}
	for _, task := range g.localCore.SessionTasks(sessionID) {
		if task["kind"] != "compact" {
			continue
		}
		if state, _ := task["state"].(string); state != "done" {
			continue
		}
		meta := map[string]string{}
		if raw, _ := task["args"].(string); raw != "" {
			_ = json.Unmarshal([]byte(raw), &meta)
		}
		out = append(out, map[string]any{
			"id":         task["task_id"],
			"summary":    task["result"],
			"model":      meta["model"],
			"from":       meta["from"],
			"to":         meta["to"],
			"created_at": task["started_at"],
		})
	}
	return out
}

func (g *Gateway) handleAgentContext(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	sessionID := strings.TrimSpace(r.URL.Query().Get("session_id"))
	if sessionID == "" {
		badRequest(w, "session_id required")
		return
	}
	tokens := g.sessionContextTokens(sessionID)
	// The model the UI is showing wins, so the meter describes that model rather than whichever
	// one the agent happened to run last.
	requestedModel := strings.TrimSpace(r.URL.Query().Get("model_id"))
	window := modelContextWindow(requestedModel)
	// Where the window came from. Core computes the fallback itself, so before the agent
	// answers these describe Core's own table; the agent's answer overwrites them below.
	windowSource := "default"
	windowModel := requestedModel
	breakdown := map[string]any{"window": window, "system": 0, "tools": 0, "skills": 0, "mcp": 0, "conversation": tokens, "used": tokens}
	if agents := g.registry.GetAgents(true); len(agents) > 0 {
		agent := agents[0]
		if conn, err := g.dial(agent.Address); err == nil {
			// `window` is deliberately NOT sent. The agent resolves it from the operator
			// setting, the provider and the public catalogue; passing Core's own guess here
			// overrode that with a table that had gone stale, which is why the meter read 128k
			// for models that publish 1M. Core still computes a fallback below for the case
			// where the agent cannot be reached.
			args, _ := json.Marshal(map[string]any{"conversation_tokens": tokens, "session_id": sessionID, "model_id": requestedModel})
			// The agent may have to fetch the model catalogue on the first call, which is a cold
			// network round trip. 5s cut that off and silently fell back to Core's own table,
			// which read as "the window is 128k" rather than "the lookup timed out".
			ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
			res, err := agentv1.NewAgentServiceClient(conn).RunDirect(pairing.CallbackContext(ctx, agent.Address), &agentv1.RunDirectRequest{Tool: "context_usage", Args: string(args)})
			cancel()
			if err == nil && res.Success {
				var parsed map[string]any
				if json.Unmarshal([]byte(res.Result), &parsed) == nil && len(parsed) > 0 {
					breakdown = parsed
					if value, ok := parsed["window"].(float64); ok && value > 0 {
						window = int(value)
					}
					if value, ok := parsed["last_prompt_tokens"].(float64); ok && value > 0 {
						tokens = int(value)
					} else if value, ok := parsed["used"].(float64); ok {
						tokens = int(value)
					}
					// The provenance of the number is the point of the panel, and leaving it
					// inside `breakdown` meant the UI could not see it at all: it looked for
					// top-level keys and got two nulls, so every window read as unexplained.
					if value, ok := parsed["window_source"].(string); ok && value != "" {
						windowSource = value
					}
					if value, ok := parsed["window_model"].(string); ok && value != "" {
						windowModel = value
					}
				}
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"summary":       g.latestCompactSummary(sessionID),
		"tokens":        tokens,
		"window":        window,
		"window_source": windowSource,
		"window_model":  windowModel,
		"threshold":     autoCompactTokens(),
		"breakdown":     breakdown,
		"blocks":        g.compactBlocks(sessionID),
	})
}

type modelWindow struct {
	match  string
	window int
}

// Windows for the models this build knows. Kept as a last resort only: the agent resolves the
// window properly (operator setting, then the provider, then the public catalogue, then this
// kind of table) and its answer is what the meter shows. Core used to compute the number itself
// and pass it down, which made this table authoritative — and it was stale by a generation
// (deepseek at 128k, kimi at 256k, claude at 200k, all of which now ship 1M). Two tables that
// disagree, with the wrong one winning, is worse than one table.
var modelWindowTable = []modelWindow{
	{"gpt-4.1", 1048576},
	{"gpt-5", 1048576},
	{"gpt-6", 1048576},
	{"o3", 1048576},
	{"o4", 1048576},
	{"claude", 1000000},
	{"gemini", 1048576},
	{"kimi", 1000000},
	{"grok", 131072},
	{"qwen", 1000000},
	{"glm", 1048576},
	{"deepseek", 1048576},
	{"llama", 128000},
	{"mistral", 128000},
	{"muse-spark", 128000},
}

func modelContextWindow(modelID string) int {
	if value, err := strconv.Atoi(strings.TrimSpace(os.Getenv("AGENT_CONTEXT_WINDOW"))); err == nil && value > 0 {
		return value
	}
	id := strings.ToLower(strings.TrimSpace(modelID))
	if id == "" {
		return 128000
	}
	for _, entry := range modelWindowTable {
		if strings.Contains(id, entry.match) {
			return entry.window
		}
	}
	return 128000
}

func (g *Gateway) handleAgentContextSearch(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	sessionID := strings.TrimSpace(r.URL.Query().Get("session_id"))
	query := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	if sessionID == "" || query == "" {
		badRequest(w, "session_id and q required")
		return
	}
	if g.localCore == nil {
		writeJSON(w, http.StatusOK, map[string]any{"matches": []any{}})
		return
	}
	const snippet = 240
	matches := []map[string]any{}
	for _, task := range g.localCore.SessionTasks(sessionID) {
		kind, _ := task["kind"].(string)
		if kind != "agent" && kind != "compact" {
			continue
		}
		content := fmt.Sprint(task["prompt"]) + "\n" + fmt.Sprint(task["result"])
		runes := []rune(content)
		index := foldIndexRunes(content, query)
		if index < 0 {
			continue
		}
		start := index - snippet/2
		if start < 0 {
			start = 0
		}
		end := start + snippet
		if end > len(runes) {
			end = len(runes)
		}
		matches = append(matches, map[string]any{
			"id":      task["task_id"],
			"kind":    kind,
			"state":   task["state"],
			"snippet": string(runes[start:end]),
		})
		if len(matches) >= 20 {
			break
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"matches": matches})
}

func foldIndexRunes(content, query string) int {
	if query == "" {
		return -1
	}
	contentRunes := []rune(content)
	queryRunes := []rune(query)
	for i := 0; i+len(queryRunes) <= len(contentRunes); i++ {
		match := true
		for j, qr := range queryRunes {
			if unicode.ToLower(contentRunes[i+j]) != qr {
				match = false
				break
			}
		}
		if match {
			return i
		}
	}
	return -1
}

// modelContextWindowSource is modelContextWindow with the provenance kept.
//
// The settings list shows where each number came from, and a table hit and a fallback
// that happen to be the same size otherwise read identically. This mirrors the agent's
// four-way resolution as far as Core can: an operator override is `configured`, a table
// hit is `inferred`, and the constant is `default`. Core cannot know what the provider
// reported, which is why the agent's answer is preferred whenever it is reachable.
func modelContextWindowSource(modelID string) (int, string) {
	if value, err := strconv.Atoi(strings.TrimSpace(os.Getenv("AGENT_CONTEXT_WINDOW"))); err == nil && value > 0 {
		return value, "configured"
	}
	id := strings.ToLower(strings.TrimSpace(modelID))
	if id == "" {
		return 128000, "default"
	}
	for _, entry := range modelWindowTable {
		if strings.Contains(id, entry.match) {
			return entry.window, "inferred"
		}
	}
	return 128000, "default"
}

// handleAgentModelWindows resolves the context window for a batch of models.
//
// The provider panel lists models, and the number to put beside each one lives nowhere
// useful: the provider store has a `context_window` field per entry that nothing fills in
// (243 of 243 entries were zero on this machine). The value the agent actually budgets
// against is resolved at run time, so the agent is asked — once for the whole list rather
// than once per model.
func (g *Gateway) handleAgentModelWindows(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	models := []string{}
	seen := map[string]bool{}
	add := func(raw string) {
		for _, part := range strings.Split(raw, ",") {
			model := strings.TrimSpace(part)
			if model == "" || seen[model] {
				continue
			}
			seen[model] = true
			models = append(models, model)
		}
	}
	add(r.URL.Query().Get("models"))
	// The panel usually wants every model of one provider, and the store already holds
	// that list; asking the caller to serialise 200 names into a query string would put
	// them over the URL limit for no reason.
	if providerID := strings.TrimSpace(r.URL.Query().Get("provider_id")); providerID != "" && g.providerStore != nil {
		// Looked up across every kind on purpose: the panel lists providers by kind, and a
		// TTS provider's models are worth the same answer. ByKind would only find one kind.
		for _, provider := range g.providerStore.Snapshot().Providers {
			if provider.ID != providerID {
				continue
			}
			for _, model := range provider.Models {
				add(model)
			}
		}
	}
	if len(models) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"windows": []any{}, "resolved_by": "none"})
		return
	}

	type window struct {
		Model  string `json:"model"`
		Window int    `json:"window"`
		Source string `json:"source"`
	}
	resolved := make([]window, 0, len(models))
	resolvedBy := "core"
	if agents := g.registry.GetAgents(true); len(agents) > 0 {
		agent := agents[0]
		if conn, err := g.dial(agent.Address); err == nil {
			args, _ := json.Marshal(map[string]any{"models": models})
			// Same reasoning as the meter: a cold catalogue fetch is a network round trip
			// and the panel is waiting. The agent bounds this itself and falls back to its
			// name table, so the timeout only has to outlive that bound.
			ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
			res, err := agentv1.NewAgentServiceClient(conn).RunDirect(
				pairing.CallbackContext(ctx, agent.Address),
				&agentv1.RunDirectRequest{Tool: "model_windows", Args: string(args)},
			)
			cancel()
			if err == nil && res.Success {
				var parsed struct {
					Windows []window `json:"windows"`
				}
				if json.Unmarshal([]byte(res.Result), &parsed) == nil && len(parsed.Windows) > 0 {
					resolved = parsed.Windows
					resolvedBy = "agent"
				}
			}
		}
	}
	if resolvedBy == "core" {
		for _, model := range models {
			size, source := modelContextWindowSource(model)
			resolved = append(resolved, window{Model: model, Window: size, Source: source})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"windows": resolved, "resolved_by": resolvedBy})
}
