package gateway

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"math"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"0kay/core/internal/mcp"
	"0kay/core/internal/messaging"
	"0kay/core/internal/providers"
	"0kay/core/internal/registry"
	"0kay/core/internal/server"
	"0kay/core/internal/settings"
	"0kay/core/internal/stdioprovider"
	"0kay/core/internal/version"
	corev1 "0kay/gen/core/v1"
	lifev1 "0kay/gen/life/v1"

	"github.com/gorilla/websocket"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
)

type Gateway struct {
	cfg       *Config
	registry  *registry.Registry
	coreSvc   corev1.CoreServiceClient
	localCore LocalCore
	upgrader  websocket.Upgrader
	sessions  map[string]*Session
	mu        sync.RWMutex

	connMu    sync.Mutex
	conns     map[string]*grpc.ClientConn
	lifeConns map[string]*grpc.ClientConn

	submitMu   sync.Mutex
	submitting map[string]struct{}

	providerStore *providers.Store
	settingsStore *settings.Store
	uiPatches     *uiPatchStore
	stdio         *stdioprovider.Runner
	mcp           *mcp.Registry
}

func (g *Gateway) CloseConnections(address string) {
	g.connMu.Lock()
	defer g.connMu.Unlock()
	if conn, ok := g.conns[address]; ok {
		conn.Close()
		delete(g.conns, address)
	}
	for key, conn := range g.lifeConns {
		if len(key) > len(address)+1 && key[:len(address)+1] == address+"\x00" {
			conn.Close()
			delete(g.lifeConns, key)
		}
	}
}

type LocalCore interface {
	GetUsage() map[string]interface{}
	ClearUsage()
	RecordUsage(server.UsageRecord)
	GetPermissions() server.Permissions
	SetPermissions(p server.Permissions)
	ListTasks() []map[string]interface{}
	SessionTasks(string) []map[string]interface{}
	SessionTasksPage(string, string, int) ([]map[string]interface{}, bool, string)
	SessionEvents(string, int) []map[string]interface{}
	TaskDelta(string) map[string]interface{}
	RecordTask(server.TaskEvent) error
	CreateAgentSession(string) (string, error)
	HasAgentSession(string) bool
	ManageAgentSession(string, string) error
	RenameAgentSession(string, string) error
	ForkAgentSession(string) (string, error)
	MessagingAdapters(context.Context) []*messaging.Adapter
	MessagingStats() messaging.Stats
	DropPluginMessaging(string)
}

type Config struct {
	GRPCAddr string
	HTTPAddr string
}

type Session struct {
	ID       string
	Conn     *websocket.Conn
	Send     chan []byte
	Done     chan struct{}
	Registry *registry.Registry

	ctx    context.Context
	cancel context.CancelFunc
	once   sync.Once
}

func (s *Session) shutdown() {
	s.once.Do(func() {
		close(s.Done)
		if s.cancel != nil {
			s.cancel()
		}
	})
}

func (s *Session) push(payload []byte) bool {
	select {
	case <-s.Done:
		return false
	default:
	}
	select {
	case s.Send <- payload:
		return true
	case <-s.Done:
		return false
	}
}

func (g *Gateway) dial(address string) (*grpc.ClientConn, error) {
	if g.registry != nil {
		for _, plugin := range g.registry.GetPluginsByCapability("agent") {
			if plugin.Address == address {
				return g.lifeDial(plugin)
			}
		}
	}
	g.connMu.Lock()
	defer g.connMu.Unlock()
	if g.conns == nil {
		g.conns = map[string]*grpc.ClientConn{}
	}
	if connection, ok := g.conns[address]; ok {
		return connection, nil
	}
	options := []grpc.DialOption{grpc.WithTransportCredentials(insecure.NewCredentials())}
	modelAddress := os.Getenv("MOCR_ADDRESS")
	if address == modelAddress || address == "127.0.0.1:50052" || address == "localhost:50052" {
		token := os.Getenv("MOCR_GRPC_TOKEN")
		if token == "" {
			token = os.Getenv("CORE_API_TOKEN")
		}
		options = append(options, grpc.WithPerRPCCredentials(registry.NewServiceTokenCredentials(token)))
	}
	connection, err := grpc.NewClient(address, options...)
	if err != nil {
		return nil, err
	}
	g.conns[address] = connection
	return connection, nil
}

func (g *Gateway) lifeDial(life *registry.PluginInstance) (*grpc.ClientConn, error) {
	if life == nil || life.Address == "" {
		return nil, status.Error(codes.Unavailable, "LIFE has no address")
	}
	key := life.Address + "\x00" + life.PluginID
	g.connMu.Lock()
	defer g.connMu.Unlock()
	if g.lifeConns == nil {
		g.lifeConns = map[string]*grpc.ClientConn{}
	}
	if connection, ok := g.lifeConns[key]; ok {
		return connection, nil
	}
	connection, err := grpc.NewClient(
		life.Address,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithPerRPCCredentials(registry.NewServiceTokenCredentials(g.registry.Token(life.PluginID))),
	)
	if err != nil {
		return nil, err
	}
	g.lifeConns[key] = connection
	return connection, nil
}

func (g *Gateway) lifeClient() (lifev1.LifeServiceClient, bool) {
	lifes := g.registry.GetPluginsByCapability("life")
	if len(lifes) == 0 || lifes[0].Address == "" {
		return nil, false
	}
	conn, err := g.lifeDial(lifes[0])
	if err != nil {
		return nil, false
	}
	return lifev1.NewLifeServiceClient(conn), true
}

func isTransientLifeError(err error) bool {
	if err == nil {
		return false
	}
	switch status.Code(err) {
	case codes.Unavailable, codes.DeadlineExceeded, codes.ResourceExhausted:
		return true
	}
	msg := err.Error()
	return strings.Contains(msg, "connection refused") ||
		strings.Contains(msg, "actively refused") ||
		strings.Contains(msg, "Unavailable")
}

func (g *Gateway) lifeCall(ctx context.Context, fn func(lifev1.LifeServiceClient) error) error {
	var last error
	for attempt := 0; attempt < 3; attempt++ {
		client, ok := g.lifeClient()
		if !ok {
			last = fmt.Errorf("life unavailable")
		} else {
			last = fn(client)
			if last == nil {
				return nil
			}
			if !isTransientLifeError(last) {
				return last
			}
		}
		select {
		case <-ctx.Done():
			return last
		case <-time.After(time.Duration(200*(1<<attempt)) * time.Millisecond):
		}
	}
	return last
}

func NewGateway(cfg *Config, reg *registry.Registry) (*Gateway, error) {
	conn, err := grpc.NewClient(cfg.GRPCAddr, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		return nil, fmt.Errorf("failed to connect to core: %w", err)
	}

	coreSvc := corev1.NewCoreServiceClient(conn)

	return &Gateway{
		cfg:      cfg,
		registry: reg,
		coreSvc:  coreSvc,
		upgrader: websocket.Upgrader{
			CheckOrigin: func(r *http.Request) bool {
				return allowedOrigin(r)
			},
		},
		sessions: make(map[string]*Session),
		mcp:      mcp.NewRegistry(),
	}, nil
}

func (g *Gateway) SetCoreService(s LocalCore) {
	g.localCore = s
}

func (g *Gateway) SetProviderStore(s *providers.Store) {
	g.providerStore = s
}

func (g *Gateway) SetSettingsStore(s *settings.Store) {
	g.settingsStore = s
}

func (g *Gateway) SetStdioRunner(r *stdioprovider.Runner) {
	g.stdio = r
}

func (g *Gateway) ProviderStore() *providers.Store {
	return g.providerStore
}

func (g *Gateway) SettingsStore() *settings.Store {
	return g.settingsStore
}

func (g *Gateway) Handler() http.Handler {
	g.initUIPatches()
	g.loadDisabledPlugins()
	mux := http.NewServeMux()

	mux.HandleFunc("/health", g.handleHealth)
	mux.HandleFunc("/api/plugins", g.handlePlugins)
	mux.HandleFunc("/api/update/check", g.handleUpdateCheck)
	mux.HandleFunc("/api/update/check-plugins", g.handleUpdateCheckPlugins)
	mux.HandleFunc("/api/update/apply", g.handleUpdateApply)
	mux.HandleFunc("/api/update/status", g.handleUpdateStatus)
	mux.HandleFunc("/api/plugins/{name}", g.handlePluginPatch)
	mux.HandleFunc("POST /api/plugins/{name}/reconnect", g.handlePluginReconnect)
	mux.HandleFunc("POST /api/plugins/{name}/reload", g.handlePluginReload)
	mux.HandleFunc("GET /api/oauth/github/start", g.handleGitHubOAuthStart)
	mux.HandleFunc("GET /api/oauth/github/callback", g.handleGitHubOAuthCallback)
	mux.HandleFunc("GET /api/oauth/github/manifest", g.handleGitHubManifest)
	mux.HandleFunc("GET /api/oauth/github/manifest/callback", g.handleGitHubManifestCallback)
	mux.HandleFunc("GET /api/oauth/github/profile", g.handleGitHubProfile)
	mux.HandleFunc("GET /api/plugins/{name}/descriptor", g.handlePluginDescriptor)
	mux.HandleFunc("POST /api/plugins/enable", g.handlePluginEnable)
	mux.HandleFunc("POST /api/plugins/disable", g.handlePluginDisable)
	mux.HandleFunc("POST /api/plugins/install", g.handlePluginInstall)
	mux.HandleFunc("GET /api/plugins/install/status", g.handlePluginInstallStatus)
	mux.HandleFunc("POST /api/plugins/uninstall", g.handlePluginUninstall)
	mux.HandleFunc("GET /api/messaging", g.handleMessaging)
	mux.HandleFunc("GET /api/plugins/installed", g.handlePluginInstalled)
	mux.HandleFunc("GET /api/plugins/capabilities", g.handlePluginCapabilities)
	mux.HandleFunc("POST /api/plugins/pm/install", g.handlePluginInstall)
	mux.HandleFunc("POST /api/plugins/pm/uninstall", g.handlePluginUninstall)
	mux.HandleFunc("GET /api/plugins/pm/installed", g.handlePluginInstalled)
	mux.HandleFunc("GET /api/plugins/pm/status", g.handlePMStatus)
	mux.HandleFunc("POST /api/plugins/pm/update", g.handleUpdateApply)
	mux.HandleFunc("GET /api/plugins/pm/check", g.handleUpdateCheck)
	mux.HandleFunc("GET /api/plugins/pm/check-plugins", g.handleUpdateCheckPlugins)
	mux.HandleFunc("/api/plugins/{name}/ui/{path...}", g.handlePluginUI)
	mux.HandleFunc("GET /api/plugins/{name}/strings", g.handlePluginStrings)
	mux.HandleFunc("/api/plugins/{name}/proxy/{path...}", g.handlePluginProxy)
	mux.HandleFunc("/api/agents", g.handleAgents)
	mux.HandleFunc("/api/agent/sessions", g.handleAgentSessions)
	mux.HandleFunc("PATCH /api/agent/sessions/{session_id}", g.handleAgentSessionItem)
	mux.HandleFunc("DELETE /api/agent/sessions/{session_id}", g.handleAgentSessionItem)
	mux.HandleFunc("/api/agent/messages", g.handleAgentMessage)
	mux.HandleFunc("/api/agent/workspace", g.handleAgentWorkspace)
	mux.HandleFunc("/api/agent/workspaces", g.handleAgentWorkspaces)
	mux.HandleFunc("POST /api/agent/sessions/fork", g.handleAgentSessionsFork)
	mux.HandleFunc("GET /api/agent/sessions/search", g.handleAgentSessionsSearch)
	mux.HandleFunc("GET /api/agent/sessions/{session_id}/turns", g.handleAgentSessionTurns)
	mux.HandleFunc("GET /api/agent/sessions/{session_id}/events", g.handleAgentSessionEvents)
	mux.HandleFunc("GET /api/agent/pick-folder", g.handleAgentPickFolder)
	mux.HandleFunc("/api/agent/approvals", g.handleAgentApprovals)
	mux.HandleFunc("/api/agent/questions", g.handleAgentApprovals)
	mux.HandleFunc("/api/agent/inbox", g.handleAgentInbox)
	mux.HandleFunc("/api/agent/host", g.handleAgentWorkspace)
	mux.HandleFunc("GET /api/agent/tree", g.handleAgentTree)
	mux.HandleFunc("GET /api/agent/file", g.handleAgentFile)
	mux.HandleFunc("GET /api/agent/file/raw", g.handleAgentFileRaw)
	mux.HandleFunc("GET /api/agent/file/convert", g.handleAgentFileConvert)
	mux.HandleFunc("GET /api/agent/file/text", g.handleAgentFileText)
	mux.HandleFunc("POST /api/agent/file", g.handleAgentFileWrite)
	mux.HandleFunc("POST /api/agent/exec", g.handleAgentExec)
	mux.HandleFunc("GET /api/agent/browser", g.handleAgentBrowser)
	mux.HandleFunc("GET /api/agent/browser/view", g.handleAgentBrowser)
	mux.HandleFunc("GET /api/agent/browser/stream", g.handleAgentBrowserStream)
	mux.HandleFunc("POST /api/agent/browser/action", g.handleAgentBrowserAction)
	mux.HandleFunc("GET /api/agent/computeruse", g.handleAgentComputerUse)
	mux.HandleFunc("GET /api/agent/extensions", g.handleExtensions)
	mux.HandleFunc("POST /api/agent/extensions/enable", g.handleExtensionsEnable)
	mux.HandleFunc("POST /api/agent/extensions/install", g.handleExtensionsInstall)
	mux.HandleFunc("POST /api/agent/extensions/remove", g.handleExtensionsRemove)
	mux.HandleFunc("POST /api/agent/extensions/unload", g.handleExtensionsUnload)
	mux.HandleFunc("/api/agent/library", g.handleAgentLibrary)
	mux.HandleFunc("GET /api/agent/computeruse/stream", g.handleAgentComputerUseStream)
	mux.HandleFunc("/api/agent/git", g.handleAgentGit)
	mux.HandleFunc("GET /api/agent/architecture", g.handleAgentArchitecture)
	mux.HandleFunc("GET /api/agent/architecture/diff", g.handleAgentArchitectureSaved)
	mux.HandleFunc("/api/agent/compact", g.handleAgentCompact)
	mux.HandleFunc("GET /api/agent/context", g.handleAgentContext)
	mux.HandleFunc("GET /api/agent/context/windows", g.handleAgentModelWindows)
	mux.HandleFunc("GET /api/agent/context/search", g.handleAgentContextSearch)
	mux.HandleFunc("/api/skills", g.handleSkills)
	mux.HandleFunc("/api/skills/{name...}", g.handleSkills)
	mux.HandleFunc("/api/tasks/cancel", g.handleTaskCancel)
	// GET lists the queue, POST appends, DELETE drops one entry by id.
	mux.HandleFunc("/api/tasks/{task_id}/steer", g.handleTaskSteer)
	mux.HandleFunc("/api/tasks/{task_id}/cancel", g.handleTaskCancelPath)
	// A person's correction to the intent ledger the agent wrote on that turn.
	mux.HandleFunc("POST /api/tasks/{task_id}/intent", g.handleTaskIntent)
	mux.HandleFunc("/api/chat", g.handleChat)
	mux.HandleFunc("POST /api/tts", g.handleTTS)
	mux.HandleFunc("/api/asr", g.handleASR)
	mux.HandleFunc("/api/image", g.handleImage)
	mux.HandleFunc("/api/mcp/servers", g.handleMCPServers)
	mux.HandleFunc("/api/mcp/tools", g.handleMCPTools)
	mux.HandleFunc("/api/mcp/call", g.handleMCPCall)
	mux.HandleFunc("/api/life/chat", g.handleLifeChat)
	mux.HandleFunc("/api/life/compact", g.handleLifeCompact)
	mux.HandleFunc("/api/life/notifications", g.handleLifeNotifications)
	mux.HandleFunc("/api/mocr/generate", g.handleMocrGenerate)
	mux.HandleFunc("/api/models/fetch", g.handleFetchModels)
	mux.HandleFunc("/api/life/state", g.handleLifeState)
	mux.HandleFunc("/api/state", g.handleState)
	mux.HandleFunc("/api/ui/patches", g.handleUIPatches)
	mux.HandleFunc("/api/life/permissions", g.handleLifePermissions)
	mux.HandleFunc("/api/life/memories", g.handleLifeMemories)
	mux.HandleFunc("/api/life/companion", g.handleLifeCompanion)
	mux.HandleFunc("/api/usage", g.handleUsage)
	mux.HandleFunc("DELETE /api/usage", g.handleUsageClear)
	mux.HandleFunc("/api/usage/record", g.handleUsageRecord)
	mux.HandleFunc("/api/usage/clear", g.handleUsageClear)
	mux.HandleFunc("/api/models", g.handleModelsList)
	mux.HandleFunc("/api/run", g.handleRunDirect)
	mux.HandleFunc("/api/live2d", g.handleLive2D)
	mux.HandleFunc("/api/live2d/{path...}", g.handleLive2DDeletePath)
	mux.HandleFunc("/api/images", g.handleImages)
	mux.HandleFunc("/api/files", g.handleFiles)
	mux.HandleFunc("/api/net/egress", g.handleEgress)
	mux.HandleFunc("/api/tools", g.handleTools)
	mux.HandleFunc("/api/tools/", g.handleTools)
	mux.HandleFunc("/api/search", g.handleSearch)
	mux.HandleFunc("/api/search/papers", g.handlePapersSearch)
	mux.HandleFunc("/api/search/apidocs", g.handleApiDocsSearch)
	mux.HandleFunc("/api/search/packages", g.handlePackagesSearch)
	mux.HandleFunc("/api/stdio-provider/{id}/{path...}", g.handleStdioProvider)
	mux.Handle("/live2d/models/", http.StripPrefix("/live2d/models/", http.FileServer(http.Dir(live2DRoot()))))
	mux.HandleFunc("/api/tasks", g.handleTasks)
	mux.HandleFunc("/api/tasks/events", g.handleTaskEvents)
	mux.HandleFunc("/api/providers", g.handleProviders)
	mux.HandleFunc("/api/providers/{id}", g.handleProviderDeletePath)
	mux.HandleFunc("/api/providers/delete", g.handleProviderDelete)
	mux.HandleFunc("/api/providers/credentials", g.handleProviderCredentials)
	mux.HandleFunc("/api/providers/defaults", g.handleProviderDefaults)
	mux.HandleFunc("/api/settings/sections", g.handleSettingsSections)
	mux.HandleFunc("/api/settings/", g.handleSettingsSection)
	mux.HandleFunc("POST /api/settings/{id}/test", g.handleSettingsTest)
	mux.HandleFunc("/ws", g.handleWebSocket)
	g.obsRoutes(mux)
	// Catch-all for the packaged WebUI (CORE_WEBUI_DIR); API routes above win
	// because ServeMux prefers the more specific pattern.
	mux.HandleFunc("/", g.handleWebUI)

	return logMiddleware(g.pluginGuard(mux))
}

func (g *Gateway) handleHealth(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	plugins := g.registry.GetAllPlugins()
	healthy := 0
	for _, p := range plugins {
		if p.Status == corev1.PluginStatus_PLUGIN_STATUS_HEALTHY {
			healthy++
		}
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"status":  "ok",
		"plugins": len(plugins),
		"healthy": healthy,
		// The version rides the health probe so a client that is already
		// polling this endpoint can show what it is talking to, and notice a
		// restart onto a new build without a second request.
		"version":        version.String(),
		"version_source": version.Source(),
		// The number the code declares, which is not the same thing as
		// String() on a local build: that one is a commit, so a client that
		// wants to say "0.1.4" had no way to ask for it.
		"version_number": version.Semver(),
		"name":           "0KAY",
	})
}

const (
	// Plugins heartbeat every few seconds. Ten seconds late is normal under
	// load; a minute late means it is gone.
	pluginDegradedAfter = 10 * time.Second
	pluginStaleAfter    = 60 * time.Second
)

// pluginHeartbeatAge is how long since the last heartbeat, with "never" kept
// distinct from "long ago": a zero time is not an old time, and subtracting it
// would make a plugin that just registered look like it died hours ago.
func pluginHeartbeatAge(lastHeartbeat time.Time) time.Duration {
	if lastHeartbeat.IsZero() {
		return 0
	}
	return time.Since(lastHeartbeat)
}

// pluginHealth turns a status enum plus a heartbeat age into something a
// person can act on.
func pluginHealth(status string, age time.Duration) string {
	switch status {
	case "PLUGIN_STATUS_UNHEALTHY":
		return "unhealthy"
	case "PLUGIN_STATUS_DISABLED":
		return "disabled"
	}
	if age <= 0 {
		return "unknown"
	}
	if age > pluginStaleAfter {
		return "stale"
	}
	if age > pluginDegradedAfter {
		return "degraded"
	}
	return "healthy"
}

func (g *Gateway) handlePlugins(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	// Reap before listing: a plugin that stopped heartbeating should read as
	// unhealthy in the same response that reports its age, not one poll later.
	_ = g.registry.CheckStalePlugins(pluginStaleAfter)
	plugins := g.registry.GetAllPlugins()

	type pluginCheckJSON struct {
		ID     string `json:"id"`
		OK     bool   `json:"ok"`
		Detail string `json:"detail,omitempty"`
	}

	type PluginInfo struct {
		PluginID     string   `json:"plugin_id"`
		Name         string   `json:"name"`
		Version      string   `json:"version"`
		Type         string   `json:"type"`
		Capabilities []string `json:"capabilities"`
		Status       string   `json:"status"`
		ActiveTasks  int32    `json:"active_tasks"`
		Disabled     bool     `json:"disabled"`
		Builtin      bool     `json:"builtin"`
		Permissions  any      `json:"permissions,omitempty"`
		// Health answers "is this plugin alive right now". Status only flips to
		// UNHEALTHY when someone reaps it; the age is what separates a plugin
		// that died from one that is merely slow.
		Health string `json:"health"`
		// Lifecycle is the one-word phase: installed/starting/healthy/degraded/
		// stopped/failed. Health still carries the finer detail.
		Lifecycle           string  `json:"lifecycle"`
		NeedsAttention      bool    `json:"needs_attention,omitempty"`
		HeartbeatAgeSeconds float64 `json:"heartbeat_age_seconds,omitempty"`
		LastHeartbeat       string  `json:"last_heartbeat,omitempty"`
		UptimeSeconds       float64 `json:"uptime_seconds,omitempty"`
		// Checks are the plugin's own verdicts, when it reports any.
		Checks []pluginCheckJSON `json:"checks,omitempty"`
	}

	disabledNames := g.registry.DisabledNames()
	seen := map[string]bool{}
	var result []PluginInfo
	for _, p := range plugins {
		if p.Info == nil {
			continue
		}
		var perms any
		if p.Info.Permissions != nil {
			perms = map[string]any{
				"api_requires": p.Info.Permissions.ApiRequires,
				"api_exposes":  p.Info.Permissions.ApiExposes,
				"egress":       p.Info.Permissions.Egress,
			}
		}
		age := pluginHeartbeatAge(p.LastHeartbeat)
		health := pluginHealth(p.Status.String(), age)
		registered := !p.RegisteredAt.IsZero()
		phase := pluginPhase(pluginPhaseInputs{Registered: registered, Status: p.Status.String(), Health: health})
		info := PluginInfo{
			PluginID:       p.PluginID,
			Name:           p.Info.Name,
			Version:        p.Info.Version,
			Type:           p.Info.PluginType.String(),
			Capabilities:   p.Capabilities,
			Status:         p.Status.String(),
			ActiveTasks:    p.ActiveTasks,
			Disabled:       false,
			Builtin:        p.Builtin,
			Permissions:    perms,
			Health:         health,
			Lifecycle:      phase,
			NeedsAttention: phaseNeedsAttention(phase),
		}
		if !p.LastHeartbeat.IsZero() {
			info.HeartbeatAgeSeconds = math.Round(age.Seconds()*10) / 10
			info.LastHeartbeat = p.LastHeartbeat.UTC().Format(time.RFC3339)
		}
		for _, check := range p.Checks {
			if check == nil {
				continue
			}
			info.Checks = append(info.Checks, pluginCheckJSON{ID: check.Id, OK: check.Ok, Detail: check.Detail})
		}
		if !p.RegisteredAt.IsZero() {
			info.UptimeSeconds = math.Round(time.Since(p.RegisteredAt).Seconds())
		}
		result = append(result, info)
		seen[p.Info.Name] = true
	}
	for _, name := range disabledNames {
		if seen[name] {
			continue
		}
		result = append(result, PluginInfo{
			PluginID:  "disabled:" + name,
			Name:      name,
			Disabled:  true,
			Status:    "PLUGIN_STATUS_DISABLED",
			Health:    "disabled",
			Lifecycle: PhaseStopped,
		})
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(result)
}

type pluginToggleReq struct {
	Plugin string `json:"plugin"`
	Name   string `json:"name"`
}

func (g *Gateway) handlePluginEnable(w http.ResponseWriter, r *http.Request) {
	g.handlePluginToggle(w, r, true)
}

func (g *Gateway) handlePluginDisable(w http.ResponseWriter, r *http.Request) {
	g.handlePluginToggle(w, r, false)
}

func (g *Gateway) handlePluginToggle(w http.ResponseWriter, r *http.Request, enable bool) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}
	deprecated(w, "/api/plugins/{name}")
	var req pluginToggleReq
	if !decodeBody(w, r, &req, maxSmallBody) {
		return
	}
	name := req.Plugin
	if name == "" {
		name = req.Name
	}
	if name == "" {
		badRequest(w, "plugin name required")
		return
	}
	g.setPluginEnabled(name, enable, w)
}

// handlePluginReconnect is the recovery path that does not require restarting
// the whole stack: drop the cached gRPC connection so the next call dials a
// fresh socket, and clear a stale UNHEALTHY mark so the plugin can prove
// itself again with its next heartbeat.
func (g *Gateway) handlePluginReconnect(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}
	name := r.PathValue("name")
	if name == "" {
		badRequest(w, "plugin name required")
		return
	}
	if !g.knownPlugin(name) {
		notFound(w, "plugin not found")
		return
	}
	closed := 0
	for _, plugin := range g.registry.GetAllPlugins() {
		if plugin.Info == nil {
			continue
		}
		if plugin.Info.Name != name && plugin.PluginID != name {
			continue
		}
		if plugin.Address != "" {
			g.CloseConnections(plugin.Address)
			closed++
		}
	}
	g.registry.ResetHealth(name)
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"plugin":             name,
		"reconnected":        true,
		"connections_closed": closed,
		"note":               "the next call dials a fresh connection; health clears on the next heartbeat",
	})
}
func (g *Gateway) handlePluginDescriptor(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	name := r.PathValue("name")
	if name == "" {
		badRequest(w, "plugin name required")
		return
	}
	for _, plugin := range g.registry.GetAllPlugins() {
		if plugin.Info == nil {
			continue
		}
		if plugin.Info.Name != name && plugin.PluginID != name {
			continue
		}
		writeJSON(w, http.StatusOK, descriptorFor(plugin, false))
		return
	}
	if g.knownPlugin(name) {
		// Known to the install but not registered in this run: still describe it,
		// because "installed but not running" is exactly what someone is asking.
		// Switched off reads as stopped; never started reads as installed.
		phase := PhaseInstalled
		if g.registry.IsDisabled(name) {
			phase = PhaseStopped
		}
		writeJSON(w, http.StatusOK, PluginDescriptor{
			ID: name, Name: name, Kind: "unknown", Lifecycle: phase,
			Health: PluginHealthSpec{
				DegradedAfterSeconds: pluginDegradedAfter.Seconds(),
				StaleAfterSeconds:    pluginStaleAfter.Seconds(),
			},
			Surfaces: pluginSurfaces(name),
		})
		return
	}
	notFound(w, "plugin not found")
}

func (g *Gateway) handlePluginPatch(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodPatch) {
		return
	}
	name := r.PathValue("name")
	if name == "" {
		badRequest(w, "plugin name required")
		return
	}
	var req struct {
		Enabled *bool `json:"enabled"`
	}
	if !decodeBody(w, r, &req, maxSmallBody) {
		return
	}
	if req.Enabled == nil {
		badRequest(w, "enabled is required")
		return
	}
	g.setPluginEnabled(name, *req.Enabled, w)
}

func (g *Gateway) setPluginEnabled(name string, enable bool, w http.ResponseWriter) {
	if !g.knownPlugin(name) {
		notFound(w, "plugin not found")
		return
	}
	g.registry.SetEnabled(name, enable)
	g.persistDisabledPlugins()
	if !enable && g.registry != nil {
		for _, plugin := range g.registry.GetAllPlugins() {
			if plugin.PluginID == name && plugin.Address != "" {
				g.CloseConnections(plugin.Address)
			}
		}
	}
	if g.uiPatches != nil {
		g.uiPatches.Reload()
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"plugin":  name,
		"enabled": enable,
		"ok":      true,
	})
}

func (g *Gateway) knownPlugin(name string) bool {
	for _, plugin := range g.registry.GetAllPlugins() {
		if plugin.Info != nil && plugin.Info.Name == name {
			return true
		}
	}
	for _, disabled := range g.registry.DisabledNames() {
		if disabled == name {
			return true
		}
	}
	return false
}

func (g *Gateway) persistDisabledPlugins() {
	dataDir := os.Getenv("CORE_DATA_DIR")
	if dataDir == "" {
		dataDir = "data"
	}
	path := filepath.Join(dataDir, "disabled_plugins.json")
	names := g.registry.DisabledNames()
	if len(names) == 0 {
		_ = os.Remove(path)
		return
	}
	b, _ := json.Marshal(names)
	_ = os.MkdirAll(dataDir, 0o755)
	_ = os.WriteFile(path, b, 0o644)
}

func (g *Gateway) loadDisabledPlugins() {
	dataDir := os.Getenv("CORE_DATA_DIR")
	if dataDir == "" {
		dataDir = "data"
	}
	b, err := os.ReadFile(filepath.Join(dataDir, "disabled_plugins.json"))
	if err != nil {
		return
	}
	var names []string
	if json.Unmarshal(b, &names) == nil {
		g.registry.LoadDisabled(names)
	}
}

func (g *Gateway) handleChat(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}

	var req struct {
		RequestID    string  `json:"request_id"`
		Prompt       string  `json:"prompt"`
		Stream       bool    `json:"stream"`
		SessionID    string  `json:"session_id"`
		ModelID      string  `json:"model_id"`
		SystemPrompt string  `json:"system_prompt"`
		Temperature  float64 `json:"temperature"`
		MaxTokens    int32   `json:"max_tokens"`
		Messages     []struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"messages"`
	}

	if !decodeBody(w, r, &req, maxChatBody) {
		return
	}

	if req.RequestID == "" {
		req.RequestID = fmt.Sprintf("chat_%d", time.Now().UnixNano())
	}
	sessionID := req.SessionID
	if sessionID == "" {
		sessionID = "default"
	}

	var history []*corev1.ChatMessage
	for _, m := range req.Messages {
		history = append(history, &corev1.ChatMessage{Role: m.Role, Content: m.Content})
	}

	opts := chatOpts{
		RequestID:    req.RequestID,
		Prompt:       req.Prompt,
		SessionID:    sessionID,
		ModelID:      req.ModelID,
		SystemPrompt: req.SystemPrompt,
		Temperature:  req.Temperature,
		MaxTokens:    req.MaxTokens,
		Messages:     history,
	}

	if req.Stream {
		g.handleChatStream(w, r, opts)
	} else {
		g.handleChatSync(w, r, opts)
	}
}

type chatOpts struct {
	RequestID    string
	Prompt       string
	SessionID    string
	ModelID      string
	SystemPrompt string
	Temperature  float64
	MaxTokens    int32
	Messages     []*corev1.ChatMessage
}

func (o chatOpts) toCallMocrRequest(stream bool) *corev1.CallMocrRequest {
	req := &corev1.CallMocrRequest{
		RequestId:    o.RequestID,
		Prompt:       o.Prompt,
		Stream:       stream,
		SessionId:    o.SessionID,
		ModelId:      o.ModelID,
		SystemPrompt: o.SystemPrompt,
		Messages:     o.Messages,
	}
	if o.Temperature > 0 || o.MaxTokens > 0 {
		req.Context = &corev1.MocrContext{
			Temperature: o.Temperature,
			MaxTokens:   o.MaxTokens,
		}
	}
	return req
}

func (g *Gateway) handleChatSync(w http.ResponseWriter, r *http.Request, opts chatOpts) {
	stream, err := g.coreSvc.CallMocr(r.Context(), opts.toCallMocrRequest(false))
	if err != nil {
		upstreamError(w, err.Error())
		return
	}

	var result strings.Builder
	var streamErr string
	var usage *corev1.TokenUsage
	for {
		resp, err := stream.Recv()
		if err == io.EOF {
			break
		}
		if err != nil {
			upstreamError(w, err.Error())
			return
		}
		if resp.Error != "" {
			streamErr = resp.Error
		}
		result.WriteString(resp.Chunk)
		if resp.Done {
			usage = resp.Usage
		}
	}
	if streamErr != "" {
		writeErr(w, http.StatusBadGateway, "generation_failed", streamErr)
		return
	}

	payload := map[string]interface{}{
		"request_id": opts.RequestID,
		"response":   result.String(),
	}
	if usage != nil {
		payload["usage"] = map[string]int32{
			"prompt_tokens":     usage.PromptTokens,
			"completion_tokens": usage.CompletionTokens,
			"total_tokens":      usage.TotalTokens,
		}
	}
	writeJSON(w, http.StatusOK, payload)
}

func (g *Gateway) handleChatStream(w http.ResponseWriter, r *http.Request, opts chatOpts) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		unavailable(w, "streaming not supported")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	stream, err := g.coreSvc.CallMocr(r.Context(), opts.toCallMocrRequest(true))
	if err != nil {
		fmt.Fprintf(w, "event: error\ndata: %s\n\n", jsonEscape(err.Error()))
		flusher.Flush()
		return
	}

	completed := false
	for {
		resp, err := stream.Recv()
		if err == io.EOF {
			if completed {
				fmt.Fprintf(w, "event: done\ndata: {}\n\n")
			} else {
				fmt.Fprintf(w, "event: error\ndata: %s\n\n", jsonEscape("stream ended without completion"))
			}
			flusher.Flush()
			return
		}
		if err != nil {
			fmt.Fprintf(w, "event: error\ndata: %s\n\n", jsonEscape(err.Error()))
			flusher.Flush()
			return
		}
		if resp.Error != "" {
			data, _ := json.Marshal(map[string]string{
				"request_id": resp.RequestId,
				"error":      resp.Error,
			})
			fmt.Fprintf(w, "event: error\ndata: %s\n\n", data)
			flusher.Flush()
			return
		}

		data, _ := json.Marshal(resp)
		fmt.Fprintf(w, "event: chunk\ndata: %s\n\n", data)
		flusher.Flush()

		if resp.Done {
			completed = true
			fmt.Fprintf(w, "event: done\ndata: {}\n\n")
			flusher.Flush()
			return
		}
	}
}

func jsonEscape(s string) string {
	b, err := json.Marshal(s)
	if err != nil {
		return `"` + s + `"`
	}
	return string(b)
}

func (g *Gateway) handleMocrGenerate(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Deprecation", "true")
	w.Header().Set("Link", `</api/chat>; rel="successor-version"`)
	g.handleChat(w, r)
}

func (g *Gateway) handleLifeChat(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}
	var req struct {
		RequestID   string          `json:"request_id"`
		SessionID   string          `json:"session_id"`
		UserID      string          `json:"user_id"`
		Prompt      string          `json:"prompt"`
		Persona     json.RawMessage `json:"persona"`
		History     json.RawMessage `json:"history"`
		Attachments []Attachment    `json:"attachments"`
	}
	if !decodeBody(w, r, &req, maxLifeChatBody) {
		return
	}
	if req.Prompt == "" && len(req.Attachments) == 0 {
		badRequest(w, "prompt required")
		return
	}
	req.Prompt += attachmentPrompt(req.Attachments)
	if req.RequestID == "" {
		req.RequestID = fmt.Sprintf("life_%d", time.Now().UnixNano())
	}
	if req.SessionID == "" {
		req.SessionID = "webui:default"
	}
	if req.UserID == "" {
		req.UserID = "webui"
	}
	// Check streaming support before the upstream call so a non-streamable
	// writer fails fast instead of after LIFE already accepted the message.
	flusher, ok := w.(http.Flusher)
	if !ok {
		unavailable(w, "streaming unavailable")
		return
	}
	lifes := g.registry.GetPluginsByCapability("life")
	if len(lifes) == 0 || lifes[0].Address == "" {
		unavailable(w, "LIFE is unavailable")
		return
	}
	conn, err := g.lifeDial(lifes[0])
	if err != nil {
		upstreamError(w, err.Error())
		return
	}
	stream, err := lifev1.NewLifeServiceClient(conn).OnUserMessage(r.Context(), &lifev1.OnUserMessageRequest{
		SessionId: req.SessionID, UserId: req.UserID, Message: req.Prompt, AdapterType: "webui", PersonaJson: string(req.Persona), HistoryJson: string(req.History),
	})
	if err != nil {
		upstreamError(w, err.Error())
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	completed := false
	for {
		resp, err := stream.Recv()
		if err == io.EOF {
			if !completed {
				data, _ := json.Marshal(map[string]string{"request_id": req.RequestID, "error": "stream ended without completion"})
				fmt.Fprintf(w, "event: error\ndata: %s\n\n", data)
				flusher.Flush()
			}
			return
		}
		if err != nil {
			data, _ := json.Marshal(map[string]string{"request_id": req.RequestID, "error": err.Error()})
			fmt.Fprintf(w, "event: error\ndata: %s\n\n", data)
			flusher.Flush()
			return
		}
		payload := map[string]interface{}{
			"request_id": req.RequestID, "chunk": resp.Chunk, "done": resp.Done, "task_id": resp.TaskStarted,
			"think_summary": resp.ThinkSummary, "mental_energy": resp.MentalEnergy,
		}
		if emotion := resp.GetEmotionState(); emotion != nil {
			payload["emotion"] = map[string]float64{"valence": emotion.Valence, "arousal": emotion.Arousal, "connection": emotion.Connection, "irritation": emotion.Irritation}
		}
		data, _ := json.Marshal(payload)
		fmt.Fprintf(w, "event: chunk\ndata: %s\n\n", data)
		flusher.Flush()
		if resp.Done {
			completed = true
			fmt.Fprint(w, "event: done\ndata: {}\n\n")
			flusher.Flush()
			return
		}
	}
}

func (g *Gateway) handleLifeCompact(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}
	var req struct {
		SessionID string          `json:"session_id"`
		History   json.RawMessage `json:"history"`
		Persona   json.RawMessage `json:"persona"`
	}
	if !decodeBody(w, r, &req, maxLifeChatBody) {
		return
	}
	lifes := g.registry.GetPluginsByCapability("life")
	if len(lifes) == 0 || lifes[0].Address == "" {
		unavailable(w, "LIFE is unavailable")
		return
	}
	conn, err := g.lifeDial(lifes[0])
	if err != nil {
		upstreamError(w, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	resp, err := lifev1.NewLifeServiceClient(conn).CompactConversation(ctx, &lifev1.CompactConversationRequest{SessionId: req.SessionID, HistoryJson: string(req.History), PersonaJson: string(req.Persona)})
	if err != nil {
		upstreamError(w, err.Error())
		return
	}
	if !resp.Ok {
		writeErr(w, http.StatusBadRequest, "compact_failed", resp.Error)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"summary": resp.Summary})
}

func (g *Gateway) handleLifeNotifications(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet, http.MethodPost) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	defer cancel()
	if r.Method == http.MethodPost {
		var body struct {
			SessionID string   `json:"session_id"`
			IDs       []string `json:"ids"`
		}
		if !decodeBody(w, r, &body, maxSmallBody) {
			return
		}
		if body.SessionID == "" {
			badRequest(w, "invalid acknowledgement")
			return
		}
		payload, _ := json.Marshal(body)
		var response *lifev1.ManageCompanionResponse
		if err := g.lifeCall(ctx, func(client lifev1.LifeServiceClient) error {
			var callErr error
			response, callErr = client.ManageCompanion(ctx, &lifev1.ManageCompanionRequest{Action: "ack_notifications", PayloadJson: string(payload)})
			return callErr
		}); err != nil || !response.GetOk() {
			upstreamError(w, "notification acknowledgement failed")
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	var resp *lifev1.GetNotificationsResponse
	if err := g.lifeCall(ctx, func(client lifev1.LifeServiceClient) error {
		var callErr error
		resp, callErr = client.GetNotifications(ctx, &lifev1.GetNotificationsRequest{SessionId: r.URL.Query().Get("session_id")})
		return callErr
	}); err != nil {
		upstreamError(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"notifications": resp.Notifications})
}

func (g *Gateway) handleWebSocket(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	conn, err := g.upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("WebSocket upgrade failed: %v", err)
		return
	}
	conn.SetReadLimit(wsReadLimit)

	ctx, cancel := context.WithCancel(context.WithoutCancel(r.Context()))
	session := &Session{
		ID:       fmt.Sprintf("ws_%d", time.Now().UnixNano()),
		Conn:     conn,
		Send:     make(chan []byte, 256),
		Done:     make(chan struct{}),
		Registry: g.registry,
		ctx:      ctx,
		cancel:   cancel,
	}

	g.mu.Lock()
	g.sessions[session.ID] = session
	g.mu.Unlock()

	go session.writePump()
	go session.readPump(g)
}

func (g *Gateway) forgetSession(session *Session) {
	g.mu.Lock()
	if g.sessions[session.ID] == session {
		delete(g.sessions, session.ID)
	}
	g.mu.Unlock()
}

const (
	wsReadLimit  = 1 << 20
	wsReadWait   = 60 * time.Second
	wsWriteWait  = 30 * time.Second
	wsPingPeriod = 30 * time.Second
)

func (s *Session) readPump(g *Gateway) {
	defer func() {
		s.shutdown()
		s.Conn.Close()
		g.forgetSession(s)
		s.Registry = nil
	}()

	_ = s.Conn.SetReadDeadline(time.Now().Add(wsReadWait))
	s.Conn.SetPongHandler(func(string) error {
		return s.Conn.SetReadDeadline(time.Now().Add(wsReadWait))
	})

	for {
		_ = s.Conn.SetReadDeadline(time.Now().Add(wsReadWait))
		_, message, err := s.Conn.ReadMessage()
		if err != nil {
			break
		}

		var req struct {
			Type      string `json:"type"`
			RequestID string `json:"request_id"`
			SessionID string `json:"session_id"`
			Prompt    string `json:"prompt"`
			Messages  []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}

		if err := json.Unmarshal(message, &req); err != nil {
			continue
		}

		switch req.Type {
		case "chat":
			sessionID := req.SessionID
			if sessionID == "" {
				sessionID = "default"
			}
			var history []*corev1.ChatMessage
			for _, m := range req.Messages {
				history = append(history, &corev1.ChatMessage{Role: m.Role, Content: m.Content})
			}
			go s.handleChatRequest(g.coreSvc, req.RequestID, req.Prompt, sessionID, history)
		case "ping":
			s.push([]byte(`{"type":"pong"}`))
		}
	}
}

func (s *Session) handleChatRequest(coreSvc corev1.CoreServiceClient, requestID, prompt, sessionID string, history []*corev1.ChatMessage) {
	stream, err := coreSvc.CallMocr(s.ctx, &corev1.CallMocrRequest{
		RequestId: requestID,
		Prompt:    prompt,
		Stream:    true,
		SessionId: sessionID,
		Messages:  history,
	})
	if err != nil {
		errResp, _ := json.Marshal(map[string]string{
			"type":       "error",
			"request_id": requestID,
			"error":      err.Error(),
		})
		s.push(errResp)
		return
	}

	completed := false
	for {
		resp, err := stream.Recv()
		if err == io.EOF {
			payload := map[string]string{"type": "done", "request_id": requestID}
			if !completed {
				payload["type"] = "error"
				payload["error"] = "stream ended without completion"
			}
			raw, _ := json.Marshal(payload)
			s.push(raw)
			break
		}
		if err != nil {
			errResp, _ := json.Marshal(map[string]string{
				"type":       "error",
				"request_id": requestID,
				"error":      err.Error(),
			})
			s.push(errResp)
			break
		}
		if resp.Error != "" {
			errResp, _ := json.Marshal(map[string]string{
				"type":       "error",
				"request_id": requestID,
				"error":      resp.Error,
			})
			s.push(errResp)
			break
		}

		data, _ := json.Marshal(map[string]interface{}{
			"type":       "chunk",
			"request_id": requestID,
			"chunk":      resp.Chunk,
			"done":       resp.Done,
		})
		s.push(data)

		if resp.Done {
			completed = true
			if resp.Usage != nil {
				usageResp, _ := json.Marshal(map[string]interface{}{
					"type":       "usage",
					"request_id": requestID,
					"usage": map[string]int32{
						"prompt_tokens":     resp.Usage.PromptTokens,
						"completion_tokens": resp.Usage.CompletionTokens,
						"total_tokens":      resp.Usage.TotalTokens,
					},
				})
				s.push(usageResp)
			}
			break
		}
	}
}

func (s *Session) writePump() {
	defer func() {
		s.shutdown()
		s.Conn.Close()
	}()

	ticker := time.NewTicker(wsPingPeriod)
	defer ticker.Stop()
	for {
		select {
		case message := <-s.Send:
			_ = s.Conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
			if err := s.Conn.WriteMessage(websocket.TextMessage, message); err != nil {
				return
			}
		case <-ticker.C:
			_ = s.Conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
			if err := s.Conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		case <-s.Done:
			_ = s.Conn.WriteControl(websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""),
				time.Now().Add(time.Second))
			return
		}
	}
}

func (g *Gateway) handleUsage(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	if g.localCore == nil {
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"total_tokens": 0,
			"by_model":     map[string]interface{}{},
			"by_day":       map[string]interface{}{},
		})
		return
	}
	writeJSON(w, http.StatusOK, g.localCore.GetUsage())
}

func (g *Gateway) handleUsageClear(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		deprecated(w, "/api/usage")
	}
	if !allowMethod(w, r, http.MethodPost, http.MethodDelete) {
		return
	}
	if g.localCore == nil {
		unavailable(w, "core not ready")
		return
	}
	g.localCore.ClearUsage()
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"ok":    true,
		"usage": g.localCore.GetUsage(),
	})
}

func (g *Gateway) handleModelsList(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if g.providerStore == nil {
		http.Error(w, "provider store not ready", http.StatusServiceUnavailable)
		return
	}
	catalog := g.providerStore.Catalog()
	if catalog == nil {
		catalog = []providers.CatalogEntry{}
	}
	snap := g.providerStore.Snapshot()
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"models":              catalog,
		"all_model_ids":       g.providerStore.AllModels(),
		"default_provider_id": snap.DefaultProviderID,
		"default_model":       snap.DefaultModel,
		"providers":           snap.Providers,
	})
}

func (g *Gateway) handleLifePermissions(w http.ResponseWriter, r *http.Request) {
	if g.registry != nil && g.registry.IsDisabled("life") {
		unavailable(w, "LIFE is unavailable")
		return
	}
	if g.localCore == nil {
		http.Error(w, "core not ready", http.StatusServiceUnavailable)
		return
	}
	switch r.Method {
	case http.MethodGet:
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(g.localCore.GetPermissions())
	case http.MethodPost, http.MethodPut:
		var p server.Permissions
		if !decodeBody(w, r, &p, maxSmallBody) {
			return
		}
		g.localCore.SetPermissions(p)
		g.forwardLifePermissions(p)
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(g.localCore.GetPermissions())
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (g *Gateway) handleLifeMemories(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	emptyMemories := map[string]interface{}{
		"memories": []interface{}{},
		"stats": map[string]interface{}{
			"working": 0, "shortTerm": map[string]int{"total": 0}, "longTerm": 0, "avgStrength": 0,
		},
	}
	lifes := g.registry.GetPluginsByCapability("life")
	if len(lifes) == 0 || lifes[0].Address == "" {
		writeJSON(w, http.StatusOK, emptyMemories)
		return
	}

	conn, err := g.lifeDial(lifes[0])
	if err != nil {
		upstreamError(w, err.Error())
		return
	}
	client := lifev1.NewLifeServiceClient(conn)
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()

	limit := int32(100)
	if raw := r.URL.Query().Get("limit"); raw != "" {
		var parsed int
		if _, err := fmt.Sscanf(raw, "%d", &parsed); err == nil && parsed > 0 && parsed <= 500 {
			limit = int32(parsed)
		}
	}
	resp, err := client.GetMemories(ctx, &lifev1.GetMemoriesRequest{Limit: limit, Query: r.URL.Query().Get("query")})
	if err != nil {
		payload := map[string]interface{}{}
		for k, v := range emptyMemories {
			payload[k] = v
		}
		payload["error"] = err.Error()
		writeJSON(w, http.StatusOK, payload)
		return
	}

	items := make([]map[string]interface{}, 0, len(resp.Memories))
	for _, m := range resp.Memories {
		items = append(items, map[string]interface{}{
			"id":         m.Id,
			"content":    m.Content,
			"importance": m.Importance,
			"strength":   m.Strength,
			"created_at": m.CreatedAt,
			"tags":       m.Tags,
			"tier":       m.Tier,
		})
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"memories": items,
		"stats": map[string]interface{}{
			"working":     resp.WorkingCount,
			"shortTerm":   map[string]int{"total": int(resp.ShortTermCount)},
			"longTerm":    int(resp.LongTermCount),
			"avgStrength": resp.AvgStrength,
		},
	})
}

func (g *Gateway) handleLifeCompanion(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	if r.Method == http.MethodGet {
		var resp *lifev1.GetCompanionResponse
		if err := g.lifeCall(ctx, func(client lifev1.LifeServiceClient) error {
			var callErr error
			resp, callErr = client.GetCompanion(ctx, &lifev1.GetCompanionRequest{})
			return callErr
		}); err != nil {
			upstreamError(w, err.Error())
			return
		}
		writeRawJSON(w, http.StatusOK, resp.Json)
		return
	}
	if r.Method != http.MethodPost {
		allowMethod(w, r, http.MethodGet, http.MethodPost)
		return
	}
	var body struct {
		Action  string                 `json:"action"`
		Payload map[string]interface{} `json:"payload"`
	}
	if !decodeBody(w, r, &body, maxSmallBody) {
		return
	}
	payload, _ := json.Marshal(body.Payload)
	var resp *lifev1.ManageCompanionResponse
	if err := g.lifeCall(ctx, func(client lifev1.LifeServiceClient) error {
		var callErr error
		resp, callErr = client.ManageCompanion(ctx, &lifev1.ManageCompanionRequest{Action: body.Action, PayloadJson: string(payload)})
		return callErr
	}); err != nil {
		upstreamError(w, err.Error())
		return
	}
	if !resp.Ok {
		writeErr(w, http.StatusBadRequest, "companion_error", resp.Error)
		return
	}
	writeRawJSON(w, http.StatusOK, resp.Json)
}

func (g *Gateway) handleRunDirect(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}
	var req struct {
		Tool      string `json:"tool"`
		Args      string `json:"args"`
		SessionID string `json:"session_id"`
	}
	if !decodeBody(w, r, &req, maxDirectRunBody) {
		return
	}
	if req.Tool == "" {
		badRequest(w, "tool required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	resp, err := g.coreSvc.RunDirect(ctx, &corev1.RunDirectRequest{
		Tool:      req.Tool,
		Args:      req.Args,
		SessionId: req.SessionID,
	})
	if err != nil {
		upstreamError(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"success": resp.Success,
		"result":  resp.Result,
		"error":   resp.Error,
	})
}

func live2DRoot() string {
	if p := os.Getenv("LIVE2D_DIR"); p != "" {
		return p
	}
	if _, err := os.Stat(filepath.Join("..", "webui", "public")); err == nil {
		return filepath.Join("..", "webui", "public", "live2d", "models")
	}
	return filepath.Join("data", "live2d", "models")
}

func imagesRoot() string {
	if p := os.Getenv("CHAT_IMAGE_DIR"); p != "" {
		return p
	}
	dataDir := os.Getenv("CORE_DATA_DIR")
	if dataDir == "" {
		dataDir = "data"
	}
	return filepath.Join(dataDir, "uploads", "images")
}

var allowedImageExt = map[string]bool{
	".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".webp": true,
}

func (g *Gateway) handleImages(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodPost:
		r.Body = http.MaxBytesReader(w, r.Body, 16<<20)
		if err := r.ParseMultipartForm(8 << 20); err != nil {
			badRequest(w, "invalid multipart form: "+err.Error())
			return
		}
		file, hdr, err := r.FormFile("file")
		if err != nil {
			http.Error(w, "file is required", http.StatusBadRequest)
			return
		}
		defer file.Close()

		ext := strings.ToLower(filepath.Ext(hdr.Filename))
		if !allowedImageExt[ext] {
			http.Error(w, "unsupported image type", http.StatusBadRequest)
			return
		}

		root := imagesRoot()
		if err := os.MkdirAll(root, 0o755); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}

		name := fmt.Sprintf("img_%d%s", time.Now().UnixNano(), ext)
		dstPath := filepath.Join(root, name)
		dst, err := os.Create(dstPath)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		if _, err := io.Copy(dst, file); err != nil {
			dst.Close()
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		dst.Close()

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]string{
			"file": name,
			"url":  "/api/images?file=" + name,
		})

	case http.MethodGet:
		name := r.URL.Query().Get("file")
		if name == "" || strings.ContainsAny(name, `/\`) || strings.Contains(name, "..") {
			http.Error(w, "invalid file", http.StatusBadRequest)
			return
		}
		ext := strings.ToLower(filepath.Ext(name))
		if !allowedImageExt[ext] {
			http.Error(w, "unsupported image type", http.StatusBadRequest)
			return
		}
		path := filepath.Join(imagesRoot(), name)
		if _, err := os.Stat(path); err != nil {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=86400")
		http.ServeFile(w, r, path)

	default:
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
	}
}

func filesRoot() string {
	if p := os.Getenv("UPLOAD_FILE_DIR"); p != "" {
		return p
	}
	dataDir := os.Getenv("CORE_DATA_DIR")
	if dataDir == "" {
		dataDir = "data"
	}
	return filepath.Join(dataDir, "uploads", "files")
}

var uploadNamePattern = regexp.MustCompile(`^file_[0-9]+(\.[A-Za-z0-9]{1,12})?$`)

func safeUploadExt(name string) string {
	ext := strings.ToLower(filepath.Ext(name))
	if len(ext) > 13 || len(ext) < 2 {
		return ""
	}
	for _, r := range ext[1:] {
		if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9') {
			return ""
		}
	}
	return ext
}

func (g *Gateway) handleFiles(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodPost:
		r.Body = http.MaxBytesReader(w, r.Body, 64<<20)
		if err := r.ParseMultipartForm(16 << 20); err != nil {
			badRequest(w, "invalid multipart form: "+err.Error())
			return
		}
		file, hdr, err := r.FormFile("file")
		if err != nil {
			badRequest(w, "file is required")
			return
		}
		defer file.Close()

		root := filesRoot()
		if err := os.MkdirAll(root, 0o755); err != nil {
			writeErr(w, http.StatusInternalServerError, "server_error", err.Error())
			return
		}
		ext := safeUploadExt(hdr.Filename)
		name := fmt.Sprintf("file_%d%s", time.Now().UnixNano(), ext)
		dstPath := filepath.Join(root, name)
		dst, err := os.Create(dstPath)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "server_error", err.Error())
			return
		}
		written, err := io.Copy(dst, file)
		dst.Close()
		if err != nil {
			_ = os.Remove(dstPath)
			writeErr(w, http.StatusInternalServerError, "server_error", err.Error())
			return
		}

		contentType := mime.TypeByExtension(ext)
		if contentType == "" {
			contentType = "application/octet-stream"
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"file": name,
			"url":  "/api/files?file=" + name,
			"name": filepath.Base(hdr.Filename),
			"size": written,
			"mime": contentType,
		})

	case http.MethodGet:
		name := r.URL.Query().Get("file")
		if !uploadNamePattern.MatchString(name) {
			badRequest(w, "invalid file")
			return
		}
		path := filepath.Join(filesRoot(), name)
		if _, err := os.Stat(path); err != nil {
			notFound(w, "not found")
			return
		}
		if ct := mime.TypeByExtension(filepath.Ext(name)); ct != "" {
			w.Header().Set("Content-Type", ct)
		}
		w.Header().Set("Cache-Control", "public, max-age=86400")
		w.Header().Set("Content-Disposition", "attachment")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'")
		http.ServeFile(w, r, path)

	default:
		allowMethod(w, r, http.MethodGet, http.MethodPost)
	}
}

func (g *Gateway) handleTasks(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodPost:
		if g.localCore == nil {
			unavailable(w, "core not ready")
			return
		}
		var event server.TaskEvent
		if !decodeBody(w, r, &event, maxTaskBody) {
			return
		}
		if err := g.localCore.RecordTask(event); err != nil {
			writeErr(w, http.StatusConflict, "conflict", err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	case http.MethodGet:
		if g.localCore == nil {
			writeJSON(w, http.StatusOK, map[string]interface{}{"tasks": []interface{}{}})
			return
		}
		if r.URL.Query().Get("incremental") == "1" {
			writeJSON(w, http.StatusOK, g.localCore.TaskDelta(r.URL.Query().Get("cursor")))
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"tasks": g.localCore.ListTasks(),
		})
	default:
		allowMethod(w, r, http.MethodGet, http.MethodPost)
	}
}

func listLive2DModels() []map[string]string {
	root := live2DRoot()
	type entry struct {
		model map[string]string
		c3    bool
	}
	seen := map[string]entry{}
	_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if !isLive2DManifest(d.Name()) {
			return nil
		}
		rel, relErr := filepath.Rel(root, path)
		if relErr != nil {
			return nil
		}
		rel = filepath.ToSlash(rel)
		lower := strings.ToLower(rel)
		isC3 := strings.HasSuffix(lower, ".model3.json")
		id := strings.TrimSuffix(strings.TrimSuffix(rel, ".model3.json"), ".model.json")
		if existing, ok := seen[id]; ok && (existing.c3 || !isC3) {
			return nil
		}
		seen[id] = entry{
			model: map[string]string{
				"id":    id,
				"label": filepath.Base(id),
				"url":   "/live2d/models/" + rel,
			},
			c3: isC3,
		}
		return nil
	})
	out := make([]map[string]string, 0, len(seen))
	for _, e := range seen {
		out = append(out, e.model)
	}
	sort.Slice(out, func(i, j int) bool { return out[i]["id"] < out[j]["id"] })
	return out
}

func (g *Gateway) handleLive2D(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"models": listLive2DModels(),
		})
	case http.MethodPost:
		r.Body = http.MaxBytesReader(w, r.Body, 512<<20)
		if err := r.ParseMultipartForm(32 << 20); err != nil {
			http.Error(w, "invalid multipart form: "+err.Error(), http.StatusBadRequest)
			return
		}
		defer r.MultipartForm.RemoveAll()
		root := live2DRoot()
		if err := os.MkdirAll(root, 0o755); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}

		files := r.MultipartForm.File["files"]
		if len(files) == 0 {
			for _, v := range r.MultipartForm.File {
				files = append(files, v...)
				break
			}
		}
		if len(files) == 0 {
			http.Error(w, "no files", http.StatusBadRequest)
			return
		}

		var relPaths []string
		if vals, ok := r.MultipartForm.Value["paths"]; ok && len(vals) > 0 {
			_ = json.Unmarshal([]byte(vals[0]), &relPaths)
		}

		normPaths := make([]string, len(files))
		for i := range files {
			raw := ""
			if i < len(relPaths) {
				raw = relPaths[i]
			} else if files[i] != nil {
				raw = files[i].Filename
			}
			raw = strings.ReplaceAll(raw, "\\", "/")
			for strings.HasPrefix(raw, "/") {
				raw = raw[1:]
			}
			for strings.HasPrefix(raw, "./") {
				raw = raw[2:]
			}
			parts := strings.Split(raw, "/")
			cleanParts := make([]string, 0, len(parts))
			bad := false
			for _, p := range parts {
				if p == "" || p == "." || p == ".." || strings.Contains(p, ":") {
					bad = true
					break
				}
				cleanParts = append(cleanParts, p)
			}
			if bad || len(cleanParts) == 0 {
				normPaths[i] = ""
				continue
			}
			normPaths[i] = strings.Join(cleanParts, "/")
		}

		rootNames := map[string]struct{}{}
		for _, p := range normPaths {
			if p == "" {
				continue
			}
			if idx := strings.Index(p, "/"); idx > 0 {
				rootNames[p[:idx]] = struct{}{}
			} else {
				rootNames[p] = struct{}{}
			}
		}
		if len(rootNames) == 0 {
			http.Error(w, "no valid files", http.StatusBadRequest)
			return
		}
		rootName := ""
		for n := range rootNames {
			if rootName == "" {
				rootName = n
			}
		}
		counts := map[string]int{}
		order := []string{}
		for _, p := range normPaths {
			if p == "" {
				continue
			}
			var top string
			if idx := strings.Index(p, "/"); idx > 0 {
				top = p[:idx]
			} else {
				top = p
			}
			if counts[top] == 0 {
				order = append(order, top)
			}
			counts[top]++
		}
		if len(order) > 0 {
			rootName = order[0]
			for _, n := range order {
				if counts[n] > counts[rootName] {
					rootName = n
				}
			}
		}

		targetDir := filepath.Join(root, rootName)
		for i := 2; ; i++ {
			if _, err := os.Stat(targetDir); os.IsNotExist(err) {
				break
			}
			targetDir = filepath.Join(root, fmt.Sprintf("%s-%d", rootName, i))
		}
		if err := os.MkdirAll(targetDir, 0o755); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		finalRootName := filepath.Base(targetDir)

		var manifestRemainders []string
		saved := 0
		for i, fh := range files {
			rel := normPaths[i]
			if rel == "" {
				continue
			}
			remainder := rel
			if idx := strings.Index(rel, "/"); idx > 0 && rel[:idx] == rootName {
				remainder = rel[idx+1:]
				if remainder == "" {
					continue
				}
			} else if idx := strings.Index(rel, "/"); idx <= 0 {
				remainder = rel
			}
			dstPath := filepath.Join(targetDir, filepath.FromSlash(remainder))
			if !strings.HasPrefix(dstPath, targetDir) {
				continue
			}
			if err := os.MkdirAll(filepath.Dir(dstPath), 0o755); err != nil {
				continue
			}
			src, err := fh.Open()
			if err != nil {
				continue
			}
			// Stream to a temp file next to the destination and rename into
			// place, so large model archives never sit whole in memory.
			tmp, err := os.CreateTemp(filepath.Dir(dstPath), "."+filepath.Base(dstPath)+".tmp*")
			if err != nil {
				src.Close()
				continue
			}
			tmpName := tmp.Name()
			_, copyErr := io.Copy(tmp, io.LimitReader(src, 64<<20))
			closeErr := tmp.Close()
			src.Close()
			if copyErr != nil || closeErr != nil {
				_ = os.Remove(tmpName)
				continue
			}
			_ = os.Remove(dstPath)
			if err := os.Rename(tmpName, dstPath); err != nil {
				_ = os.Remove(tmpName)
				continue
			}
			saved++
			if isLive2DManifest(remainder) {
				manifestRemainders = append(manifestRemainders, remainder)
			}
		}
		if saved == 0 || len(manifestRemainders) == 0 {
			os.RemoveAll(targetDir)
			http.Error(w, "No Live2D manifest found. Upload the complete folder containing .model.json or .model3.json and its textures/model files.", http.StatusBadRequest)
			return
		}
		firstModelURL := ""
		var failures []string
		for _, rem := range manifestRemainders {
			candidate := filepath.Join(root, finalRootName, filepath.FromSlash(rem))
			err := validateLive2DManifest(candidate)
			if err == nil {
				firstModelURL = "/live2d/models/" + filepath.ToSlash(filepath.Join(finalRootName, rem))
				break
			}
			failures = append(failures, rem+": "+err.Error())
		}
		if firstModelURL == "" {
			os.RemoveAll(targetDir)
			http.Error(w, "no valid Live2D manifest: "+strings.Join(failures, "; "), http.StatusBadRequest)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]interface{}{
			"ok":        true,
			"models":    listLive2DModels(),
			"model_url": firstModelURL,
		})
	case http.MethodDelete:
		deprecated(w, "/api/live2d/{path...}")
		g.deleteLive2DModelByID(w, r.URL.Query().Get("id"))
	default:
		allowMethod(w, r, http.MethodGet, http.MethodPost, http.MethodDelete)
	}
}

func (g *Gateway) handleLive2DDeletePath(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodDelete) {
		return
	}
	g.deleteLive2DModelByID(w, r.PathValue("path"))
}

func (g *Gateway) deleteLive2DModelByID(w http.ResponseWriter, id string) {
	if err := deleteLive2DModel(id); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_model", err.Error())
		return
	}
	if g.settingsStore != nil {
		values := g.settingsStore.GetValues("live2d")
		current, _ := values["model_url"].(string)
		folder := strings.Split(id, "/")[0]
		if strings.HasPrefix(current, "/live2d/models/"+folder+"/") {
			_ = g.settingsStore.SetValues("live2d", map[string]interface{}{"enabled": false, "model_url": ""})
		}
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "models": listLive2DModels()})
}
