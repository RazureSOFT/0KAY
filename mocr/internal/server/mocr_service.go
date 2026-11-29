package server

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	mathrand "math/rand"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	mocrv1 "0kay/gen/mocr/v1"
	prov "0kay/mocr/internal/providers"
	"0kay/mocr/internal/selector"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

// retryBackoff is the delay before the next same-model attempt. A
// provider-supplied Retry-After wins (capped at 30s so an absurd header cannot
// stall the stream); otherwise the exponential 400ms*2^try capped at 5s is
// jittered down to 50-100% so concurrent turns do not retry in lockstep
// against a shared rate limit.
func retryBackoff(try int, retryAfter time.Duration) time.Duration {
	if retryAfter > 0 {
		if retryAfter > 30*time.Second {
			return 30 * time.Second
		}
		return retryAfter
	}
	base := time.Duration(400*(1<<try)) * time.Millisecond
	if base > 5*time.Second {
		base = 5 * time.Second
	}
	return time.Duration(float64(base) * (0.5 + 0.5*mathrand.Float64()))
}

// isFakeKey reports placeholder keys that must not hit the network.
func isFakeKey(key string) bool {
	k := strings.ToLower(strings.TrimSpace(key))
	if k == "" {
		return true
	}
	return strings.HasPrefix(k, "sk-test") ||
		strings.HasPrefix(k, "sk-placeholder") ||
		k == "test" ||
		k == "changeme"
}

// coreCatalog caches Core's model list (GET /api/models).
type coreCatalog struct {
	mu      sync.RWMutex
	entries []prov.ModelInfo
	loaded  time.Time
}

var catalog = &coreCatalog{}

func coreHTTPBase() string {
	if v := os.Getenv("CORE_HTTP_ADDR"); v != "" {
		return strings.TrimRight(v, "/")
	}
	return "http://127.0.0.1:8080"
}

// refreshCatalog pulls the model catalog from Core (best-effort, 15s cache).
func refreshCatalog() []prov.ModelInfo {
	catalog.mu.RLock()
	if time.Since(catalog.loaded) < 15*time.Second && len(catalog.entries) > 0 {
		entries := catalog.entries
		catalog.mu.RUnlock()
		return entries
	}
	catalog.mu.RUnlock()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, coreHTTPBase()+"/api/models", nil)
	if err != nil {
		return cachedCatalog()
	}
	coreAuth(req)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return cachedCatalog()
	}
	defer resp.Body.Close()
	var body struct {
		Models []struct {
			ID               string `json:"id"`
			Provider         string `json:"provider"`
			SupportsThinking bool   `json:"supports_thinking"`
		} `json:"models"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil || len(body.Models) == 0 {
		return cachedCatalog()
	}
	rt := currentRuntime()
	entries := make([]prov.ModelInfo, 0, len(body.Models))
	for _, m := range body.Models {
		spec := prov.ResolvePrice(m.ID, rt.PriceOverrides)
		entries = append(entries, prov.ModelInfo{
			ID:                    m.ID,
			Provider:              m.Provider,
			SupportsThinking:      m.SupportsThinking,
			MaxContextLength:      128000,
			EstimatedCostPerToken: spec.OutPerMillion / 1_000_000,
			Price:                 spec,
		})
	}
	catalog.mu.Lock()
	catalog.entries = entries
	catalog.loaded = time.Now()
	catalog.mu.Unlock()
	return entries
}

func cachedCatalog() []prov.ModelInfo {
	catalog.mu.RLock()
	defer catalog.mu.RUnlock()
	if len(catalog.entries) > 0 {
		return catalog.entries
	}
	// Last resort: hardcoded so ChooseModels never returns empty offline.
	return append(prov.GetModels("openai"), prov.GetModels("anthropic")...)
}

// MocrServiceServer implements the MocrService gRPC service.
type MocrServiceServer struct {
	mocrv1.UnimplementedMocrServiceServer
	selector *selector.Selector
}

// NewMocrServiceServer creates a new MocrServiceServer.
func NewMocrServiceServer(sel *selector.Selector) *MocrServiceServer {
	startRuntimePoll()
	return &MocrServiceServer{
		selector: sel,
	}
}

// ChooseModels selects the best models for a request (agent-only intelligent selection).
// Catalog comes from Core (/api/models) so it tracks providers.json, not a hardcoded list.
func (s *MocrServiceServer) ChooseModels(ctx context.Context, req *mocrv1.ChooseModelsRequest) (*mocrv1.ChooseModelsResponse, error) {
	if req.Prompt == "" {
		return nil, fmt.Errorf("prompt is required")
	}

	rt := currentRuntime()
	// Pinned default model (provider settings) overrides intelligent selection.
	if dm := strings.TrimSpace(rt.DefaultModel); dm != "" {
		for _, e := range refreshCatalog() {
			if strings.EqualFold(e.ID, dm) {
				spec := &mocrv1.ModelSpec{
					ModelId:               e.ID,
					Provider:              e.Provider,
					EstimatedCostPerToken: e.EstimatedCostPerToken,
					SupportsThinking:      e.SupportsThinking,
					MaxContextLength:      int32(e.MaxContextLength),
				}
				return &mocrv1.ChooseModelsResponse{
					ThinkModel:  spec,
					OutputModel: spec,
					Reasoning:   "default_model pinned in provider settings",
				}, nil
			}
		}
		log.Printf("[mocr] default_model %q not found in catalog; falling back to selector", dm)
	}

	difficulty := 0.5
	requireThinking := false
	maxTokens := 1024
	costBudget := 1.0

	if req.Context != nil {
		difficulty = req.Context.DifficultyHint
		requireThinking = req.Context.RequireThinking
		maxTokens = int(req.Context.MaxTokens)
		costBudget = req.Context.CostBudget
	}

	// Model selection strategy from the provider settings (auto|quality|cost).
	strategy := rt.Strategy
	if strategy == "quality" {
		requireThinking = true
	} else if strategy == "cost" {
		requireThinking = false
	}
	result := s.selector.SelectWithStrategy(strategy, refreshCatalog(), req.Prompt, difficulty, requireThinking, maxTokens, costBudget)

	return &mocrv1.ChooseModelsResponse{
		ThinkModel: &mocrv1.ModelSpec{
			ModelId:               result.ThinkModel.ID,
			Provider:              result.ThinkModel.Provider,
			EstimatedCostPerToken: result.ThinkModel.EstimatedCostPerToken,
			SupportsThinking:      result.ThinkModel.SupportsThinking,
			MaxContextLength:      int32(result.ThinkModel.MaxContextLength),
		},
		OutputModel: &mocrv1.ModelSpec{
			ModelId:               result.OutputModel.ID,
			Provider:              result.OutputModel.Provider,
			EstimatedCostPerToken: result.OutputModel.EstimatedCostPerToken,
			SupportsThinking:      result.OutputModel.SupportsThinking,
			MaxContextLength:      int32(result.OutputModel.MaxContextLength),
		},
		Reasoning: result.Reasoning,
	}, nil
}

// Generate streams text generation from the selected model (real provider when credentials present).
func (s *MocrServiceServer) Generate(req *mocrv1.GenerateRequest, stream mocrv1.MocrService_GenerateServer) error {
	if req.ModelId == "" {
		return fmt.Errorf("model_id is required")
	}

	// Real path: credentials passed by Core (or agent with provider config)
	if req.ApiKey != "" && req.BaseUrl != "" {
		return s.generateReal(req, stream)
	}

	// No credentials configured — surface an explicit offline marker (not a silent echo).
	log.Printf("[mocr] no credentials for model=%s, offline fallback", req.ModelId)
	return status.Error(codes.FailedPrecondition, "no provider credentials configured")
}

func (s *MocrServiceServer) generateReal(req *mocrv1.GenerateRequest, stream mocrv1.MocrService_GenerateServer) error {
	msgs := make([]prov.ChatMessage, 0, len(req.Messages))
	for _, m := range req.Messages {
		cm := prov.ChatMessage{Role: m.Role, Content: m.Content, ToolCallID: m.ToolCallId, ReasoningContent: m.ReasoningContent}
		// Legacy agents carried prior thinking through tool_call_id (unused
		// for role=assistant); keep decoding it during the transition.
		if m.Role == "assistant" && cm.ReasoningContent == "" && cm.ToolCallID != "" {
			cm.ReasoningContent = cm.ToolCallID
			cm.ToolCallID = ""
		}
		for _, tc := range m.ToolCalls {
			cm.ToolCalls = append(cm.ToolCalls, prov.ToolCall{
				ID:        tc.Id,
				Name:      tc.FunctionName,
				Arguments: tc.Arguments,
			})
		}
		for _, p := range m.ContentParts {
			cm.Parts = append(cm.Parts, prov.MessagePart{Type: p.Type, Text: p.Text, ImageURL: p.ImageUrl, MimeType: p.MimeType})
		}
		msgs = append(msgs, cm)
	}

	// Fake/test keys hang or 401 on the wire; fail fast offline (explicit, not echo)
	if isFakeKey(req.ApiKey) {
		log.Printf("[mocr] fake key, offline fallback model=%s", req.ModelId)
		return status.Error(codes.FailedPrecondition, "placeholder API key")
	}

	// Overall deadline so a hung provider cannot block the SSE forever
	// (shared across auto-switch attempts).
	timeout := 5 * time.Minute
	if configured, err := time.ParseDuration(os.Getenv("MOCR_GENERATION_TIMEOUT")); err == nil && configured > 0 {
		timeout = configured
	}
	ctx, cancel := context.WithTimeout(stream.Context(), timeout)
	defer cancel()

	thinkingLevel := ""
	if headers, ok := metadata.FromIncomingContext(stream.Context()); ok {
		if values := headers.Get("x-0kay-thinking-level"); len(values) > 0 {
			thinkingLevel = values[0]
		}
	}
	requestID := firstMeta(stream.Context(), "x-0kay-request-id")
	sessionID := firstMeta(stream.Context(), "x-0kay-session-id")

	// Model/credentials actually in use (swapped on auto-switch).
	curModel, curProvider, curBaseURL, curKey := req.ModelId, req.Provider, req.BaseUrl, req.ApiKey

	thinkingChunks := 0
	buildOpts := func(r *mocrv1.GenerateRequest) prov.GenerateOptions {
		opts := prov.GenerateOptions{
			Provider:      curProvider,
			BaseURL:       curBaseURL,
			APIKey:        curKey,
			ModelID:       curModel,
			Messages:      msgs,
			SystemPrompt:  r.SystemPrompt,
			MaxTokens:     int(r.MaxTokens),
			Temperature:   r.Temperature,
			Stream:        true,
			Thinking:      r.Thinking,
			ToolChoice:    r.ToolChoice,
			ThinkingLevel: thinkingLevel,
		}
		for _, t := range r.Tools {
			fn := t.GetFunction()
			if fn == nil || fn.GetName() == "" {
				continue
			}
			opts.Tools = append(opts.Tools, prov.ToolDef{
				Name:           fn.GetName(),
				Description:    fn.GetDescription(),
				ParametersJSON: fn.GetParametersJson(),
			})
		}
		if opts.MaxTokens <= 0 {
			opts.MaxTokens = 1024
		}
		// Stream reasoning/thinking deltas live so the UI can show the chain
		// while the model is thinking, then collapse it when the answer starts.
		opts.OnThinking = func(delta string) bool {
			thinkingChunks++
			return stream.Send(&mocrv1.GenerateResponse{ThinkingContent: delta}) == nil
		}
		return opts
	}

	rt := currentRuntime()
	attempts := 1
	if rt.AutoSwitch {
		attempts += rt.SwitchMaxAttempts
	}
	// max_retries: same-model retries for transient provider errors before switching.
	innerTries := 1 + rt.MaxRetries

	var targets []swapTarget
	var targetsReady bool
	var lastErr error
	sawEmpty := false

	for attempt := 0; attempt < attempts; attempt++ {
		if attempt > 0 {
			if !targetsReady {
				targetsReady = true
				if snap, ok := fetchProviderSnapshot(); ok {
					targets = swapTargets(req.ModelId, rt.FallbackModels, snap)
				}
			}
			if attempt-1 >= len(targets) {
				break
			}
			t := targets[attempt-1]
			log.Printf("[mocr] auto-switch %d/%d: model %s -> %s", attempt, attempts-1, curModel, t.model)
			curModel, curProvider, curBaseURL, curKey = t.model, t.cred.Provider, t.cred.BaseURL, t.cred.APIKey
		}

		var fullText strings.Builder
		var info *prov.FinishInfo
		var err error
		chunks := 0
		for try := 0; try < innerTries; try++ {
			fullText.Reset()
			chunks = 0
			thinkingChunks = 0
			info, err = prov.Generate(ctx, buildOpts(req), func(chunk string) bool {
				chunks++
				fullText.WriteString(chunk)
				if sendErr := stream.Send(&mocrv1.GenerateResponse{Chunk: chunk}); sendErr != nil {
					return false
				}
				return true
			})
			if err == nil || chunks > 0 || thinkingChunks > 0 || try+1 >= innerTries || !prov.IsRetryable(err) {
				break
			}
			backoff := retryBackoff(try, prov.RetryAfter(err))
			log.Printf("[mocr] retry %d/%d model=%s after error: %v (backoff %s)", try+1, innerTries-1, curModel, err, backoff)
			select {
			case <-ctx.Done():
			case <-time.After(backoff):
			}
		}

		if err == nil {
			hasPayload := chunks > 0 || (info != nil && (len(info.ToolCalls) > 0 || info.ReasoningContent != ""))
			if hasPayload {
				return finishGenerate(req, curModel, lastErr, info, &fullText, requestID, sessionID, stream)
			}
			// Empty response (no text / tool calls / reasoning) → switch model.
			log.Printf("[mocr] empty response model=%s; trying next model", curModel)
			sawEmpty = true
			continue
		}
		if chunks > 0 || thinkingChunks > 0 {
			// Content/thinking was already streamed — retrying would duplicate output.
			log.Printf("[mocr] provider failed mid-stream model=%s: %v", curModel, err)
			return status.Error(codes.Unavailable, "provider error: "+err.Error())
		}
		log.Printf("[mocr] real generate failed model=%s: %v", curModel, err)
		lastErr = err
		sawEmpty = false
	}

	if lastErr != nil {
		return status.Error(codes.Unavailable, "provider error: "+lastErr.Error())
	}
	if sawEmpty {
		return status.Error(codes.Unavailable, "empty response from all candidate models")
	}
	return status.Error(codes.Unavailable, "provider error")
}

// finishGenerate reports usage (on the model actually used) and sends the final Done response.
func finishGenerate(req *mocrv1.GenerateRequest, modelID string, lastErr error, info *prov.FinishInfo, fullText *strings.Builder, requestID, sessionID string, stream mocrv1.MocrService_GenerateServer) error {

	if info == nil {
		info = &prov.FinishInfo{FinishReason: "stop"}
	}

	promptTokens := info.PromptTokens
	completionTokens := info.OutputTokens
	cachedTokens := info.CachedTokens
	if promptTokens < 0 {
		promptTokens = 0
	}
	if completionTokens < 0 {
		completionTokens = 0
	}
	if cachedTokens < 0 {
		cachedTokens = 0
	}
	// A cache hit larger than the prompt would imply a >100% hit rate.
	if cachedTokens > promptTokens {
		cachedTokens = promptTokens
	}
	if promptTokens == 0 {
		n := len(req.SystemPrompt)
		for _, m := range req.Messages {
			n += len(m.Content)
		}
		promptTokens = int32((n + 3) / 4)
	}
	if completionTokens == 0 {
		completionTokens = int32((len(fullText.String()) + 3) / 4)
	}
	costUSD := prov.ResolvePrice(modelID, rtVal.PriceOverrides).EstimateCost(int(promptTokens), int(completionTokens))
	if costUSD < 0 {
		costUSD = 0
	}
	reportUsage(requestID, sessionID, modelID, promptTokens, completionTokens, cachedTokens, costUSD)

	final := &mocrv1.GenerateResponse{
		Done:            true,
		FinishReason:    mapFinish(info.FinishReason),
		ThinkingContent: info.ReasoningContent,
		Model:           modelID,
		RequestedModel:  req.ModelId,
		Usage: &mocrv1.TokenUsage{
			PromptTokens:     promptTokens,
			CompletionTokens: completionTokens,
			TotalTokens:      promptTokens + completionTokens,
			// The provider reported this and the field existed on FinishInfo all along; it was
			// dropped here because the proto message had nowhere to put it. Without it the
			// usage figures below cannot tell a cache hit from a full-price prompt.
			CachedTokens: info.CachedTokens,
		},
	}
	if modelID != req.ModelId {
		// The requested model failed and a fallback produced this output.
		if lastErr != nil {
			final.FallbackReason = lastErr.Error()
		} else {
			final.FallbackReason = "requested model produced no output"
		}
	}
	if len(info.ToolCalls) > 0 {
		final.Role = "assistant"
		final.Text = fullText.String()
		for _, tc := range info.ToolCalls {
			final.ToolCalls = append(final.ToolCalls, &mocrv1.ToolCall{
				Id:           tc.ID,
				Type:         "function",
				FunctionName: tc.Name,
				Arguments:    tc.Arguments,
			})
		}
	}
	return stream.Send(final)
}

func mapFinish(reason string) mocrv1.FinishReason {
	switch strings.ToLower(reason) {
	case "length", "max_tokens":
		return mocrv1.FinishReason_FINISH_REASON_LENGTH
	case "content_filter", "content_filter_result":
		return mocrv1.FinishReason_FINISH_REASON_CONTENT_FILTER
	case "error":
		return mocrv1.FinishReason_FINISH_REASON_ERROR
	default:
		return mocrv1.FinishReason_FINISH_REASON_STOP
	}
}

func firstMeta(ctx context.Context, key string) string {
	if headers, ok := metadata.FromIncomingContext(ctx); ok {
		if values := headers.Get(key); len(values) > 0 {
			return values[0]
		}
	}
	return ""
}
