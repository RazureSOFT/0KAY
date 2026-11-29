package gateway

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"0kay/core/internal/pairing"
	agentv1 "0kay/gen/agent/v1"
)

func (g *Gateway) handleAgentWorkspace(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost && r.URL.Path != "/api/agent/workspace" {
		allowMethod(w, r, http.MethodGet)
		return
	}
	if !allowMethod(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	id := r.URL.Query().Get("executor_id")
	agents := g.registry.GetAgents(true)
	for _, agent := range agents {
		if id != "" && agent.PluginID != id {
			continue
		}
		conn, err := g.dial(agent.Address)
		if err != nil {
			upstreamError(w, err.Error())
			return
		}
		tool := "workspace_browse"
		if r.URL.Path == "/api/agent/host" {
			tool = "host_status"
		}
		args, _ := json.Marshal(map[string]string{"path": r.URL.Query().Get("path")})
		if r.Method == http.MethodPost {
			var body struct {
				Path string `json:"path"`
				Name string `json:"name"`
			}
			if !decodeBody(w, r, &body, maxSmallBody) {
				return
			}
			tool = "workspace_mkdir"
			args, _ = json.Marshal(body)
		}
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		result, err := agentv1.NewAgentServiceClient(conn).RunDirect(pairing.CallbackContext(ctx, agent.Address), &agentv1.RunDirectRequest{Tool: tool, Args: string(args)})
		if err != nil {
			upstreamError(w, err.Error())
			return
		}
		if !result.Success {
			writeErr(w, http.StatusBadRequest, "workspace_error", result.Error)
			return
		}
		writeRawJSON(w, http.StatusOK, result.Result)
		return
	}
	unavailable(w, "selected executor unavailable")
}

func (g *Gateway) handleAgentCompact(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}
	var body struct {
		SessionID string `json:"session_id"`
		ModelID   string `json:"model_id"`
	}
	if !decodeBody(w, r, &body, maxSmallBody) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 120*time.Second)
	defer cancel()
	summary, err := g.compactSession(ctx, body.SessionID, body.ModelID)
	if err != nil {
		message := err.Error()
		switch {
		case strings.Contains(message, "invalid session"), strings.Contains(message, "no conversation"):
			badRequest(w, message)
		case strings.Contains(message, "wait for active work"):
			writeErr(w, http.StatusConflict, "conflict", message)
		default:
			upstreamError(w, message)
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"summary": summary})
}

func (g *Gateway) agentRunDirect(w http.ResponseWriter, r *http.Request, tool string, args map[string]string) {
	g.agentRunDirectWithTimeout(w, r, tool, args, 15*time.Second)
}

func (g *Gateway) agentRunDirectWithTimeout(w http.ResponseWriter, r *http.Request, tool string, args map[string]string, timeout time.Duration) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	id := r.URL.Query().Get("executor_id")
	raw, _ := json.Marshal(args)
	for _, agent := range g.registry.GetAgents(true) {
		if id != "" && agent.PluginID != id {
			continue
		}
		conn, err := g.dial(agent.Address)
		if err != nil {
			upstreamError(w, err.Error())
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), timeout)
		defer cancel()
		result, err := agentv1.NewAgentServiceClient(conn).RunDirect(
			pairing.CallbackContext(ctx, agent.Address),
			&agentv1.RunDirectRequest{Tool: tool, Args: string(raw)},
		)
		if err != nil {
			upstreamError(w, err.Error())
			return
		}
		if !result.Success {
			writeErr(w, http.StatusBadRequest, "agent_error", result.Error)
			return
		}
		writeRawJSON(w, http.StatusOK, result.Result)
		return
	}
	unavailable(w, "selected executor unavailable")
}

// callAgentTool runs one direct tool call and returns its raw result, without writing a
// response. Separated from agentRunDirectWithTimeout because a caller that has to transform the
// payload before sending it (decoding a file body, changing the content type) cannot hand the
// tool result straight to the wire.
func (g *Gateway) callAgentTool(r *http.Request, tool string, args map[string]any) (string, error) {
	id, _ := args["executor_id"].(string)
	delete(args, "executor_id")
	raw, err := json.Marshal(args)
	if err != nil {
		return "", err
	}
	for _, agent := range g.registry.GetAgents(true) {
		if id != "" && agent.PluginID != id {
			continue
		}
		conn, err := g.dial(agent.Address)
		if err != nil {
			continue
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		result, callErr := agentv1.NewAgentServiceClient(conn).RunDirect(
			pairing.CallbackContext(ctx, agent.Address),
			&agentv1.RunDirectRequest{Tool: tool, Args: string(raw)},
		)
		cancel()
		if callErr != nil {
			continue
		}
		if !result.Success {
			return "", fmt.Errorf("%s", result.Error)
		}
		return result.Result, nil
	}
	return "", fmt.Errorf("selected executor unavailable")
}

func (g *Gateway) handleAgentFileConvert(w http.ResponseWriter, r *http.Request) {
	g.agentRunDirectWithTimeout(w, r, "workspace_convert", map[string]string{
		"path":   r.URL.Query().Get("path"),
		"target": r.URL.Query().Get("target"),
	}, 160*time.Second)
}

func (g *Gateway) handleAgentFileText(w http.ResponseWriter, r *http.Request) {
	g.agentRunDirectWithTimeout(w, r, "workspace_extract_text", map[string]string{"path": r.URL.Query().Get("path")}, 40*time.Second)
}

func (g *Gateway) handleAgentTree(w http.ResponseWriter, r *http.Request) {
	g.agentRunDirect(w, r, "workspace_tree", map[string]string{"path": r.URL.Query().Get("path")})
}

func (g *Gateway) handleAgentFile(w http.ResponseWriter, r *http.Request) {
	g.agentRunDirect(w, r, "workspace_read", map[string]string{
		"path":   r.URL.Query().Get("path"),
		"offset": r.URL.Query().Get("offset"),
		"limit":  r.URL.Query().Get("limit"),
	})
}

// handleAgentFileRaw streams a file's bytes.
//
// It used to forward the `workspace_read_binary` tool result verbatim, which is
// `{path, size, base64}` — JSON. That is fine for a caller that wants to decode it, and wrong
// for the one use this endpoint actually has: an `<img src>` or a sandboxed iframe. A browser
// given `application/json` will not render it, so an inline diagram or screenshot silently
// failed to load while the harness reported 200.
func (g *Gateway) handleAgentFileRaw(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	path := r.URL.Query().Get("path")
	if strings.TrimSpace(path) == "" {
		badRequest(w, "path is required")
		return
	}
	payload, err := g.callAgentTool(r, "workspace_read_binary", map[string]any{
		"path":        path,
		"executor_id": r.URL.Query().Get("executor_id"),
	})
	if err != nil {
		writeErr(w, http.StatusBadGateway, "read_failed", err.Error())
		return
	}
	var result struct {
		Base64 string `json:"base64"`
		Size   int    `json:"size"`
	}
	if err := json.Unmarshal([]byte(payload), &result); err != nil || result.Base64 == "" {
		writeErr(w, http.StatusBadGateway, "decode_failed", "executor returned no file body")
		return
	}
	data, err := base64.StdEncoding.DecodeString(result.Base64)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "decode_failed", "file body was not valid base64")
		return
	}
	// Type by extension. `http.DetectContentType` is not used: for SVG it reports text/xml or
	// text/plain, and a browser will not render either inside an <img>.
	w.Header().Set("Content-Type", mediaTypeForPath(path))
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

// mediaTypeForPath maps a file extension to the type a browser needs to render it inline.
func mediaTypeForPath(path string) string {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".avif":
		return "image/avif"
	case ".bmp":
		return "image/bmp"
	case ".ico":
		return "image/x-icon"
	case ".html", ".htm":
		return "text/html; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".json":
		return "application/json"
	case ".pdf":
		return "application/pdf"
	case ".txt", ".md", ".log":
		return "text/plain; charset=utf-8"
	}
	return "application/octet-stream"
}

func (g *Gateway) runDirectPost(w http.ResponseWriter, r *http.Request, tool string, timeout time.Duration) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}
	var body map[string]interface{}
	if !decodeBody(w, r, &body, maxTaskBody) {
		return
	}
	id, _ := body["executor_id"].(string)
	delete(body, "executor_id")
	args, err := json.Marshal(body)
	if err != nil {
		badRequest(w, "invalid request body")
		return
	}
	for _, agent := range g.registry.GetAgents(true) {
		if id != "" && agent.PluginID != id {
			continue
		}
		conn, err := g.dial(agent.Address)
		if err != nil {
			upstreamError(w, err.Error())
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), timeout)
		defer cancel()
		result, err := agentv1.NewAgentServiceClient(conn).RunDirect(
			pairing.CallbackContext(ctx, agent.Address),
			&agentv1.RunDirectRequest{Tool: tool, Args: string(args)},
		)
		if err != nil {
			upstreamError(w, err.Error())
			return
		}
		if !result.Success {
			writeErr(w, http.StatusBadRequest, "agent_error", result.Error)
			return
		}
		writeRawJSON(w, http.StatusOK, result.Result)
		return
	}
	unavailable(w, "selected executor unavailable")
}

func (g *Gateway) handleAgentFileWrite(w http.ResponseWriter, r *http.Request) {
	g.runDirectPost(w, r, "workspace_write", 30*time.Second)
}

func (g *Gateway) handleAgentExec(w http.ResponseWriter, r *http.Request) {
	if g.localCore != nil && !g.localCore.GetPermissions().ComputerUse {
		writeErr(w, http.StatusForbidden, "computer_use_disabled", "computer_use permission is disabled")
		return
	}
	g.runDirectPost(w, r, "terminal_exec", 320*time.Second)
}

func (g *Gateway) handleAgentPickFolder(w http.ResponseWriter, r *http.Request) {
	g.agentRunDirectWithTimeout(w, r, "workspace_pick", map[string]string{
		"title": r.URL.Query().Get("title"),
	}, 300*time.Second)
}
