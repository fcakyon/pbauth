package oauth

import (
	"crypto/rand"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/types"
)

const (
	deviceCodeTTL     = 10 * time.Minute
	devicePollSeconds = 5
)

// Keep pending requests separate from authorization codes, which always have a user and PKCE binding.
func (s *Server) deviceCollection() string { return s.collections.Codes + "_device" }

func (s *Server) ensureDeviceCodes(app core.App) error {
	users, err := app.FindCollectionByNameOrId(s.collections.Users)
	if err != nil {
		return err
	}
	name := s.deviceCollection()
	return ensureCollection(app, name, func(c *core.Collection) {
		clearCollectionAPIRules(c)
		addMissingFields(c,
			&core.TextField{Name: "device_hash", Required: true, Hidden: true, Max: 64},
			&core.TextField{Name: "user_hash", Required: true, Hidden: true, Max: 64},
			&core.TextField{Name: "client_id", Required: true, Max: 512},
			&core.TextField{Name: "label", Max: 120},
			&core.TextField{Name: "resource", Required: true, Max: 1024},
			&core.JSONField{Name: "scopes", Required: true, MaxSize: 8192},
			&core.RelationField{Name: "user", CollectionId: users.Id, MaxSelect: 1, CascadeDelete: true},
			&core.BoolField{Name: "denied"},
			&core.TextField{Name: "token_id", Max: 128},
			&core.DateField{Name: "expires", Required: true},
			&core.DateField{Name: "next_poll"},
			&core.NumberField{Name: "interval_seconds", OnlyInt: true},
		)
		for _, field := range []string{"device_hash", "user_hash", "expires"} {
			c.AddIndex("idx_"+sanitizeIndexSegment(name)+"_"+field, field != "expires", field, "")
		}
	})
}

func (s *Server) handleDeviceAuthorization(r *core.RequestEvent) error {
	r.Response.Header().Set("Cache-Control", "no-store")
	r.Response.Header().Set("Pragma", "no-cache")
	if !s.spend("device:"+r.RealIP(), 20) {
		return r.JSON(http.StatusTooManyRequests, oauthErrorBody("temporarily_unavailable", "device request rate limit exceeded"))
	}
	r.Request.Body = http.MaxBytesReader(r.Response, r.Request.Body, MaxCIMDBytes)
	if err := r.Request.ParseForm(); err != nil {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_request", "malformed form body"))
	}
	form := r.Request.PostForm
	client, ok := s.deviceClients[form.Get("client_id")]
	if !ok {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("unauthorized_client", "device authorization is not enabled for this client"))
	}
	resource, err := s.normalizeAndValidateResource(form.Get("resource"))
	if err != nil {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_target", err.Error()))
	}
	scopes, err := s.clientScopes(client, form.Get("scope"))
	if err != nil {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_scope", err.Error()))
	}
	label, err := normalizeGrantLabel(form.Get("label"))
	if err != nil {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_request", err.Error()))
	}
	col, err := s.app.FindCollectionByNameOrId(s.deviceCollection())
	if err != nil {
		return err
	}
	deviceCode := randomHex(32)
	userCode := rand.Text()[:10]
	record := core.NewRecord(col)
	record.Set("device_hash", sha256Hex(deviceCode))
	record.Set("user_hash", sha256Hex(userCode))
	record.Set("client_id", client.ClientID)
	record.Set("label", label)
	record.Set("resource", resource)
	record.Set("scopes", scopes)
	record.Set("expires", types.NowDateTime().Add(deviceCodeTTL))
	record.Set("interval_seconds", devicePollSeconds)
	if err := s.app.Save(record); err != nil {
		return err
	}
	userCode = userCode[:5] + "-" + userCode[5:]
	verificationURI := s.Issuer() + normalizePath(s.cfg.DeviceVerificationPath, "")
	return r.JSON(http.StatusOK, map[string]any{
		"device_code": deviceCode, "user_code": userCode,
		"verification_uri": verificationURI,
		// A fragment keeps the code out of server logs.
		"verification_uri_complete": verificationURI + "#user_code=" + userCode,
		"expires_in":                int(deviceCodeTTL.Seconds()), "interval": devicePollSeconds,
	})
}

func (s *Server) handleDeviceConsent(r *core.RequestEvent) error {
	if !s.isAuthorizedUser(r.Auth) {
		return r.JSON(http.StatusForbidden, oauthErrorBody("access_denied", "authorized user session required"))
	}
	if !s.spend("device-consent:"+r.Auth.Id, 10) || !s.spend("device-consent-ip:"+r.RealIP(), 60) {
		return r.JSON(http.StatusTooManyRequests, oauthErrorBody("temporarily_unavailable", "too many verification attempts"))
	}
	var req struct {
		Code           string  `json:"user_code"`
		Decision       string  `json:"decision"`
		ExpectedUserID string  `json:"expected_user_id"`
		RequestID      string  `json:"request_id"`
		Label          *string `json:"label"`
	}
	r.Request.Body = http.MaxBytesReader(r.Response, r.Request.Body, 4096)
	if err := r.BindBody(&req); err != nil || req.Code == "" {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_request", "user_code is required"))
	}
	if req.Decision != "" && req.Decision != "approve" && req.Decision != "deny" {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_request", "invalid decision"))
	}
	if req.Decision != "" && req.ExpectedUserID != r.Auth.Id {
		return r.JSON(http.StatusForbidden, oauthErrorBody("access_denied", "active user session changed"))
	}
	if req.Decision == "approve" && req.Label != nil {
		normalized, err := normalizeGrantLabel(*req.Label)
		if err != nil {
			return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_request", err.Error()))
		}
		*req.Label = normalized
	}
	code := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(req.Code), "-", ""))
	var result map[string]any
	resolve := func(tx core.App) error {
		record, err := tx.FindFirstRecordByData(s.deviceCollection(), "user_hash", sha256Hex(code))
		if err != nil {
			return err
		}
		client, ok := s.deviceClients[record.GetString("client_id")]
		if !ok || record.GetBool("denied") || record.GetString("user") != "" || !record.GetDateTime("expires").Time().After(time.Now()) {
			return sql.ErrNoRows
		}
		if req.Decision == "" {
			var scopes []string
			if err := record.UnmarshalJSONField("scopes", &scopes); err != nil {
				return err
			}
			result = map[string]any{
				"request_id": record.Id, "expected_user_id": r.Auth.Id,
				"client_id": client.ClientID, "client_name": client.ClientName,
				"resource": record.GetString("resource"), "scopes": scopes,
				"scope_details": s.scopeDetailsFor(scopes),
			}
			if label := record.GetString("label"); label != "" {
				result["label"] = label
			}
			return nil
		}
		if req.RequestID != record.Id {
			return sql.ErrNoRows
		}
		if req.Decision == "deny" {
			record.Set("denied", true)
		} else {
			if req.Label != nil {
				record.Set("label", *req.Label)
			}
			record.Set("user", r.Auth.Id)
		}
		result = map[string]any{"decision": req.Decision}
		return tx.Save(record)
	}
	var err error
	if req.Decision == "" {
		err = resolve(s.app)
	} else {
		s.mu.Lock()
		defer s.mu.Unlock()
		err = s.app.RunInTransaction(resolve)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_request", "unknown or inactive user code"))
	}
	if err != nil {
		return err
	}
	return r.JSON(http.StatusOK, result)
}

func (s *Server) handleDeviceExchange(r *core.RequestEvent) error {
	form := r.Request.PostForm
	client, ok := s.deviceClients[form.Get("client_id")]
	if !ok {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("unauthorized_client", "device authorization is not enabled for this client"))
		return nil
	}
	code := form.Get("device_code")
	if code == "" {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_request", "device_code is required"))
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var outcome tokenOutcome
	fail := func(code string) error {
		outcome = tokenOutcome{status: http.StatusBadRequest, errBody: map[string]any{"error": code}}
		return nil
	}
	err := s.app.RunInTransaction(func(tx core.App) error {
		rec, err := tx.FindFirstRecordByData(s.deviceCollection(), "device_hash", sha256Hex(code))
		if errors.Is(err, sql.ErrNoRows) {
			return fail("invalid_grant")
		}
		if err != nil {
			return err
		}
		if rec.GetString("client_id") != client.ClientID {
			return fail("invalid_grant")
		}
		now := types.NowDateTime()
		switch {
		case !rec.GetDateTime("expires").Time().After(now.Time()):
			return fail("expired_token")
		case rec.GetBool("denied"):
			return fail("access_denied")
		case !s.matchesRequestedResource(form.Get("resource"), rec.GetString("resource")):
			return fail("invalid_target")
		case rec.GetString("user") == "":
			interval := rec.GetInt("interval_seconds")
			status := "authorization_pending"
			if rec.GetDateTime("next_poll").Time().After(now.Time()) {
				interval += devicePollSeconds
				rec.Set("interval_seconds", interval)
				status = "slow_down"
			}
			rec.Set("next_poll", now.Add(time.Duration(interval)*time.Second))
			if err := tx.Save(rec); err != nil {
				return err
			}
			return fail(status)
		case rec.GetString("token_id") != "":
			grant, err := tx.FindFirstRecordByData(s.collections.Tokens, "token_id", rec.GetString("token_id"))
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if err == nil {
				if replayed, ok := s.replayGrant(tx, grant, code); ok {
					outcome = replayed
					return nil
				}
			}
			return fail("invalid_grant")
		}
		outcome, err = s.issueGrant(tx, rec, client, code)
		if err != nil {
			return err
		}
		if outcome.errBody != nil {
			return tx.Delete(rec)
		}
		// The response can be lost, so the code repeats it until the code's own expiry.
		rec.Set("token_id", outcome.grant.GetString("token_id"))
		return tx.Save(rec)
	})
	return writeGrantOutcome(r, outcome, err)
}
