package gateway

import (
	"0kay/core/internal/pairing"
	agentv1 "0kay/gen/agent/v1"
	corev1 "0kay/gen/core/v1"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

func (g *Gateway) handleAgentSessions(w http.ResponseWriter, r *http.Request) {
	if g.localCore == nil {
		unavailable(w, "core not ready")
		return
	}
	switch r.Method {
	case http.MethodPatch, http.MethodDelete:
		deprecated(w, "/api/agent/sessions/{session_id}")
		var body struct {
			SessionID string `json:"session_id"`
			Action    string `json:"action"`
			Title     string `json:"title"`
		}
		if !decodeBody(w, r, &body, 8192) {
			return
		}
		if body.SessionID == "" {
			badRequest(w, "session_id required")
			return
		}
		g.manageAgentSession(w, r.Method, body.SessionID, body.Action, body.Title)
	case http.MethodGet:
		sessions := []map[string]interface{}{}
		for _, task := range g.localCore.ListTasks() {
			if task["kind"] == "agent_session" {
				sessions = append(sessions, task)
			}
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"sessions": sessions})
	case http.MethodPost:
		var body struct {
			Title string `json:"title"`
		}
		if !decodeBody(w, r, &body, 8192) {
			return
		}
		id, err := g.localCore.CreateAgentSession(body.Title)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		writeJSON(w, http.StatusCreated, map[string]string{"session_id": id})
	default:
		allowMethod(w, r, http.MethodGet, http.MethodPost, http.MethodPatch, http.MethodDelete)
	}
}

func (g *Gateway) handleAgentSessionItem(w http.ResponseWriter, r *http.Request) {
	if g.localCore == nil {
		unavailable(w, "core not ready")
		return
	}
	sessionID := r.PathValue("session_id")
	if sessionID == "" {
		badRequest(w, "session_id required")
		return
	}
	switch r.Method {
	case http.MethodDelete:
		g.manageAgentSession(w, r.Method, sessionID, "delete", "")
	case http.MethodPatch:
		var body struct {
			Action string `json:"action"`
			Title  string `json:"title"`
		}
		if !decodeBody(w, r, &body, 8192) {
			return
		}
		g.manageAgentSession(w, r.Method, sessionID, body.Action, body.Title)
	default:
		allowMethod(w, r, http.MethodPatch, http.MethodDelete)
	}
}

func (g *Gateway) handleAgentSessionEvents(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	if g.localCore == nil {
		unavailable(w, "core not ready")
		return
	}
	sessionID := r.PathValue("session_id")
	if sessionID == "" {
		badRequest(w, "session_id required")
		return
	}
	after := 0
	if raw := strings.TrimSpace(r.URL.Query().Get("after")); raw != "" {
		if value, err := strconv.Atoi(raw); err == nil && value > 0 {
			after = value
		}
	}
	events := g.localCore.SessionEvents(sessionID, after)
	writeJSON(w, http.StatusOK, map[string]interface{}{"events": events, "count": len(events)})
}

func (g *Gateway) handleAgentSessionTurns(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	if g.localCore == nil {
		unavailable(w, "core not ready")
		return
	}
	sessionID := r.PathValue("session_id")
	if sessionID == "" {
		badRequest(w, "session_id required")
		return
	}
	limit := 50
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if value, err := strconv.Atoi(raw); err == nil {
			limit = value
		}
	}
	rows, more, next := g.localCore.SessionTasksPage(sessionID, strings.TrimSpace(r.URL.Query().Get("before")), limit)
	writeJSON(w, http.StatusOK, map[string]interface{}{"tasks": rows, "more": more, "next": next})
}

func (g *Gateway) manageAgentSession(w http.ResponseWriter, method, sessionID, action, title string) {
	if method == http.MethodDelete {
		action = "delete"
	}
	if action == "rename" {
		if err := g.localCore.RenameAgentSession(sessionID, title); err != nil {
			writeErr(w, http.StatusConflict, "conflict", err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	if err := g.localCore.ManageAgentSession(sessionID, action); err != nil {
		writeErr(w, http.StatusConflict, "conflict", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// acquireSessionSubmit reserves the submit slot for a session and reports
// whether this caller won it. It closes the check-then-submit window in
// handleAgentMessage where two concurrent posts could both observe "no
// active task" and double-submit. Release with releaseSessionSubmit.
func (g *Gateway) acquireSessionSubmit(sessionID string) bool {
	g.submitMu.Lock()
	defer g.submitMu.Unlock()
	if g.submitting == nil {
		g.submitting = map[string]struct{}{}
	}
	if _, busy := g.submitting[sessionID]; busy {
		return false
	}
	g.submitting[sessionID] = struct{}{}
	return true
}

func (g *Gateway) releaseSessionSubmit(sessionID string) {
	g.submitMu.Lock()
	delete(g.submitting, sessionID)
	g.submitMu.Unlock()
}

func (g *Gateway) handleAgentMessage(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}
	var body struct {
		SessionID   string       `json:"session_id"`
		Prompt      string       `json:"prompt"`
		AgentType   string       `json:"agent_type"`
		ExecutorID  string       `json:"executor_id"`
		Workdir     string       `json:"workdir"`
		ModelID     string       `json:"model_id"`
		Intensity   string       `json:"thinking_intensity"`
		Permission  string       `json:"permission_mode"`
		Language    string       `json:"language"`
		MinimalMode bool         `json:"minimal_mode"`
		Attachments []Attachment `json:"attachments"`
	}
	if !decodeBody(w, r, &body, maxAgentBody) {
		return
	}
	if strings.TrimSpace(body.Prompt) == "" {
		badRequest(w, "prompt required")
		return
	}
	if g.localCore == nil || !g.localCore.HasAgentSession(body.SessionID) {
		writeErr(w, http.StatusNotFound, "not_found", "session not found")
		return
	}
	// Hold a per-session submit slot from the "no active task" check through
	// the UseAgent call so two concurrent posts cannot both pass the check
	// and double-submit into the same session.
	if !g.acquireSessionSubmit(body.SessionID) {
		writeErr(w, http.StatusConflict, "conflict", "session already has an active task")
		return
	}
	defer g.releaseSessionSubmit(body.SessionID)
	for _, task := range g.localCore.SessionTasks(body.SessionID) {
		if task["state"] == "running" || task["state"] == "pending" {
			writeErr(w, http.StatusConflict, "conflict", "session already has an active task")
			return
		}
	}
	id := fmt.Sprintf("agent-task:%d", time.Now().UnixNano())
	if body.Intensity == "" {
		body.Intensity = "medium"
	}
	switch body.Intensity {
	case "off", "low", "medium", "high", "max":
	default:
		value, err := strconv.ParseFloat(body.Intensity, 64)
		if err != nil || math.IsNaN(value) || math.IsInf(value, 0) || value < 0 || value > 100 {
			badRequest(w, "thinking intensity must be between 0 and 100")
			return
		}
	}
	if body.ModelID == "" {
		body.ModelID = "MOCR"
	}
	if body.Permission == "" {
		body.Permission = "normal"
	}
	if body.Permission != "normal" && body.Permission != "full_access" {
		badRequest(w, "invalid permission mode")
		return
	}
	compactNeeded := g.sessionContextTokens(body.SessionID) >= autoCompactTokens()
	if summary := g.latestCompactSummary(body.SessionID); summary != "" {
		body.Prompt = "Summary of earlier context in this session (carry it forward). If you need exact details that were folded away, call session_context_search with keywords and then session_context_decompress with a returned id.\n" + summary + "\n\n---\n\n" + body.Prompt
	}
	metadata := map[string]string{"session_id": body.SessionID, "executor_id": body.ExecutorID, "workdir": body.Workdir, "model_id": body.ModelID, "thinking_intensity": body.Intensity, "permission_mode": body.Permission, "language": body.Language}
	if body.MinimalMode {
		metadata["minimal_mode"] = "1"
	}
	if encoded := encodeAttachments(body.Attachments); encoded != "" {
		metadata["attachments"] = encoded
	}
	response, err := g.coreSvc.UseAgent(r.Context(), &corev1.UseAgentRequest{TaskId: id, CallerId: "webui", Prompt: body.Prompt, AgentType: body.AgentType, Metadata: metadata})
	if err != nil {
		writeErr(w, http.StatusBadGateway, "upstream_error", err.Error())
		return
	}
	if compactNeeded {
		g.autoCompactAsync(body.SessionID, body.ModelID)
	}
	status := http.StatusAccepted
	if !response.Accepted {
		status = http.StatusServiceUnavailable
	}
	writeJSON(w, status, map[string]interface{}{"task_id": response.TaskId, "accepted": response.Accepted, "message": response.Message})
}

func (g *Gateway) latestCompactSummary(sessionID string) string {
	if g.localCore == nil || sessionID == "" {
		return ""
	}
	for _, task := range g.localCore.SessionTasks(sessionID) {
		if task["kind"] != "compact" || task["state"] != "done" {
			continue
		}
		if result, _ := task["result"].(string); strings.TrimSpace(result) != "" {
			return result
		}
	}
	return ""
}

func (g *Gateway) handleTaskCancel(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}
	deprecated(w, "/api/tasks/{task_id}/cancel")
	var body struct {
		TaskID string `json:"task_id"`
	}
	if !decodeBody(w, r, &body, maxSmallBody) {
		return
	}
	if body.TaskID == "" {
		badRequest(w, "task_id required")
		return
	}
	g.cancelTask(w, r, body.TaskID)
}

func (g *Gateway) handleTaskCancelPath(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}
	taskID := r.PathValue("task_id")
	if taskID == "" {
		badRequest(w, "task_id required")
		return
	}
	g.cancelTask(w, r, taskID)
}

func (g *Gateway) cancelTask(w http.ResponseWriter, r *http.Request, taskID string) {
	response, err := g.coreSvc.CancelAgent(r.Context(), &corev1.CancelAgentRequest{TaskId: taskID, CallerId: "webui"})
	if err != nil {
		writeErr(w, http.StatusBadGateway, "upstream_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"success": response.Success, "message": response.Message})
}

// handleTaskSteer queues a user instruction for a task that is already running.
//
// The task is not interrupted. The agent drains the queue after its current tool
// call returns, which is the only point where the previous result is known and
// the next step has not been chosen yet. That is why this returns 202 with a
// queue depth instead of pretending the agent has already reacted.
// handleTaskSteer queues a user instruction for a task that is already running.
//
// The task is not interrupted. The agent drains the queue after its current tool
// call returns, which is the only point where the previous result is known and
// the next step has not been chosen yet. That is why this returns 202 with a
// queue depth instead of pretending the agent has already reacted.
//
// GET lists what is still waiting, so the browser renders the queue the agent
// holds rather than a local guess that drifts when another window types.
// POST appends one instruction.
// DELETE drops one by id, for the case where the user typed faster than the
// agent moved and wants a line back before it is delivered.
func (g *Gateway) handleTaskSteer(w http.ResponseWriter, r *http.Request) {
	taskID := r.PathValue("task_id")
	if taskID == "" {
		badRequest(w, "task_id required")
		return
	}
	switch r.Method {
	case http.MethodGet:
		g.steerForward(w, r, taskID, "task_steer_status", map[string]any{"task_id": taskID}, "")
	case http.MethodPost:
		var body struct {
			Text       string `json:"text"`
			SessionID  string `json:"session_id"`
			ExecutorID string `json:"executor_id"`
		}
		if !decodeBody(w, r, &body, maxSmallBody) {
			return
		}
		if strings.TrimSpace(body.Text) == "" {
			badRequest(w, "text required")
			return
		}
		g.steerForward(w, r, taskID, "task_steer", map[string]any{
			"task_id":    taskID,
			"session_id": body.SessionID,
			"text":       body.Text,
		}, body.ExecutorID)
	case http.MethodDelete:
		var body struct {
			ID         string `json:"id"`
			ExecutorID string `json:"executor_id"`
		}
		if !decodeBody(w, r, &body, maxSmallBody) {
			return
		}
		if strings.TrimSpace(body.ID) == "" {
			badRequest(w, "id required")
			return
		}
		g.steerForward(w, r, taskID, "task_steer_cancel", map[string]any{
			"task_id": taskID,
			"id":      body.ID,
		}, body.ExecutorID)
	default:
		allowMethod(w, r, http.MethodGet, http.MethodPost, http.MethodDelete)
	}
}

// steerForward delivers one task_steer* direct call to the executor that owns
// the task.
//
// Every one of them answers with the queue as the agent holds it, so the caller
// never has to merge its own copy with the server's. `executor` pins the call to
// one plugin when the browser knows which executor runs the task; otherwise the
// first healthy one that accepts it wins, which is the same rule the rest of the
// gateway uses.
func (g *Gateway) steerForward(w http.ResponseWriter, r *http.Request, taskID, tool string, args map[string]any, executor string) {
	payload, err := json.Marshal(args)
	if err != nil {
		badRequest(w, "invalid arguments")
		return
	}
	for _, agent := range g.registry.GetAgents(true) {
		if executor != "" && agent.PluginID != executor {
			continue
		}
		conn, dialErr := g.dial(agent.Address)
		if dialErr != nil {
			continue
		}
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		result, callErr := agentv1.NewAgentServiceClient(conn).RunDirect(
			pairing.CallbackContext(ctx, agent.Address),
			&agentv1.RunDirectRequest{Tool: tool, Args: string(payload)},
		)
		cancel()
		if callErr != nil {
			continue
		}
		if !result.Success {
			// The task is not running on this executor: say so rather than
			// queue text that would never be read.
			writeErr(w, http.StatusConflict, "conflict", result.Error)
			return
		}
		var reply map[string]any
		_ = json.Unmarshal([]byte(result.Result), &reply)
		if reply == nil {
			reply = map[string]any{}
		}
		reply["ok"] = true
		reply["executor_id"] = agent.PluginID
		status := http.StatusOK
		if tool == "task_steer" {
			status = http.StatusAccepted
		}
		writeJSON(w, status, reply)
		return
	}
	writeErr(w, http.StatusServiceUnavailable, "unavailable", "no healthy executor to deliver the message")
}

// handleTaskIntent rewrites the intent ledger of one turn.
//
// The ledger is the agent's own record of what the user asked for, and the gate
// derives the completion rate from it. Letting a person edit it is the one
// exception to "only the agent writes here": a row the reviewer invented, or a
// description that names the wrong thing, would otherwise be counted against the
// turn for good, and the only way out would be to run the task again.
//
// The rate is not accepted from the caller — the agent recomputes it from the
// rows it is handed, so an edit cannot buy a percentage the rows do not support.
func (g *Gateway) handleTaskIntent(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}
	taskID := r.PathValue("task_id")
	if taskID == "" {
		badRequest(w, "task_id required")
		return
	}
	var body struct {
		TaskID     string           `json:"task_id"`
		SessionID  string           `json:"session_id"`
		Approach   *string          `json:"approach"`
		Intents    []map[string]any `json:"intents"`
		ExecutorID string           `json:"executor_id"`
	}
	if !decodeBody(w, r, &body, maxTaskBody) {
		return
	}
	// A missing list is a malformed request, not a lifecycle fact about the turn.
	// Answering it with the executor's "not running here" would send the panel
	// looking for a finished task when the real problem is the body; an empty
	// list is legitimate (it clears the ledger).
	if body.Intents == nil {
		badRequest(w, "intents must be an array")
		return
	}
	args := map[string]any{"task_id": taskID, "session_id": body.SessionID, "intents": body.Intents}
	// Only forward `approach` when the caller sent it: an absent field means "leave
	// the plan line alone", an empty string means "clear it", and a plain string
	// cannot tell those two apart.
	if body.Approach != nil {
		args["approach"] = *body.Approach
	}
	payload, err := json.Marshal(args)
	if err != nil {
		badRequest(w, "invalid arguments")
		return
	}
	var refusal string
	for _, agent := range g.registry.GetAgents(true) {
		if body.ExecutorID != "" && agent.PluginID != body.ExecutorID {
			continue
		}
		conn, dialErr := g.dial(agent.Address)
		if dialErr != nil {
			continue
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		result, callErr := agentv1.NewAgentServiceClient(conn).RunDirect(
			pairing.CallbackContext(ctx, agent.Address),
			&agentv1.RunDirectRequest{Tool: "intent_edit", Args: string(payload)},
		)
		cancel()
		if callErr != nil {
			continue
		}
		if !result.Success {
			// "Not running on this executor" is executor-scoped, not a verdict on
			// the task: with more than one agent process the turn lives on exactly
			// one of them, so keep looking. Only the last refusal is reported.
			refusal = result.Error
			continue
		}
		var reply map[string]any
		_ = json.Unmarshal([]byte(result.Result), &reply)
		if reply == nil {
			reply = map[string]any{}
		}
		reply["ok"] = true
		reply["executor_id"] = agent.PluginID
		writeJSON(w, http.StatusOK, reply)
		return
	}
	if refusal == "" {
		writeErr(w, http.StatusServiceUnavailable, "unavailable", "no healthy executor holds the ledger for this turn")
		return
	}
	writeErr(w, http.StatusConflict, "conflict", refusal)
}

func (g *Gateway) handleAgentSessionsFork(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}
	if g.localCore == nil {
		unavailable(w, "core not ready")
		return
	}
	var body struct {
		SessionID string `json:"session_id"`
	}
	if !decodeBody(w, r, &body, maxSmallBody) {
		return
	}
	if strings.TrimSpace(body.SessionID) == "" {
		badRequest(w, "session_id required")
		return
	}
	id, err := g.localCore.ForkAgentSession(body.SessionID)
	if err != nil {
		writeErr(w, http.StatusConflict, "conflict", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"session_id": id})
}

func (g *Gateway) handleAgentSessionsSearch(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	if g.localCore == nil {
		unavailable(w, "core not ready")
		return
	}
	query := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	matches := []map[string]any{}
	if query == "" {
		writeJSON(w, http.StatusOK, map[string]any{"matches": matches})
		return
	}
	limit := 20
	titles := map[string]string{}
	snippets := map[string]string{}
	seen := map[string]bool{}
	add := func(sessionID, snippet string) {
		if sessionID == "" || seen[sessionID] || len(matches) >= limit {
			return
		}
		seen[sessionID] = true
		matches = append(matches, map[string]any{"session_id": sessionID, "title": titles[sessionID], "snippet": snippet})
	}
	tasks := g.localCore.ListTasks()
	for _, task := range tasks {
		if task["kind"] != "agent_session" {
			continue
		}
		sessionID, _ := task["session_id"].(string)
		title, _ := task["prompt"].(string)
		if sessionID == "" {
			continue
		}
		titles[sessionID] = title
		if strings.Contains(strings.ToLower(title), query) {
			add(sessionID, title)
		}
	}
	for _, task := range tasks {
		sessionID, _ := task["session_id"].(string)
		kind, _ := task["kind"].(string)
		if sessionID == "" || seen[sessionID] || (kind != "agent" && kind != "compact") {
			continue
		}
		prompt, _ := task["prompt"].(string)
		result, _ := task["result"].(string)
		text := strings.TrimSpace(strings.Join([]string{prompt, result}, "\n"))
		if !strings.Contains(strings.ToLower(text), query) {
			continue
		}
		if snippets[sessionID] == "" {
			snippets[sessionID] = snippetAround(text, query)
		}
		add(sessionID, snippets[sessionID])
	}
	writeJSON(w, http.StatusOK, map[string]any{"matches": matches})
}

func snippetAround(text, query string) string {
	lower := strings.ToLower(text)
	index := strings.Index(lower, query)
	if index < 0 {
		index = 0
	}
	start := index - 40
	if start < 0 {
		start = 0
	}
	end := index + len(query) + 60
	if end > len(text) {
		end = len(text)
	}
	for start > 0 && !utf8.RuneStart(text[start]) {
		start--
	}
	for end < len(text) && !utf8.RuneStart(text[end]) {
		end++
	}
	snippet := strings.TrimSpace(text[start:end])
	if start > 0 {
		snippet = "…" + snippet
	}
	if end < len(text) {
		snippet += "…"
	}
	return snippet
}
