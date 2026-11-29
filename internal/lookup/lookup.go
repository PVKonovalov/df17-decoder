// Package lookup fetches aircraft and route data from one configured online provider, on the user's request only.
package lookup

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	// CacheTTL is how long answers, "not found" included, are kept.
	CacheTTL = 24 * time.Hour

	timeout   = 5 * time.Second
	maxBody   = 64 << 10
	maxCache  = 10_000
	maxField  = 64
	userAgent = "df17-decoder"
)

// ErrNotFound means the provider doesn't know the aircraft or callsign.
var ErrNotFound = errors.New("lookup: not found")

// Aircraft is what a provider knows about an airframe, mapped to the reference fields.
type Aircraft struct {
	Registration string `json:"registration,omitempty"`
	TypeCode     string `json:"typeCode,omitempty"`
	TypeName     string `json:"typeName,omitempty"`
	Operator     string `json:"operator,omitempty"`
}

// Route is what a provider knows about a callsign: the airport codes of each end ("LLBG TLV": ICAO, then IATA when
// known) and the airline name.
type Route struct {
	Origin      string `json:"origin,omitempty"`
	Destination string `json:"destination,omitempty"`
	Airline     string `json:"airline,omitempty"`
}

// Provider answers lookups from one source; ErrNotFound when it doesn't know the key.
type Provider interface {
	Aircraft(ctx context.Context, icao string) (Aircraft, error)
	Route(ctx context.Context, callsign string) (Route, error)
}

// providers builds each known provider from its API base (its default when empty) and HTTP client.
var providers = map[string]struct {
	defaultURL string
	build      func(base string, hc *http.Client) Provider
}{
	"adsbdb": {adsbdbURL, func(base string, hc *http.Client) Provider { return &adsbdb{base: base, http: hc} }},
}

// Providers lists the provider names lookup.provider accepts.
func Providers() []string {
	names := make([]string, 0, len(providers))
	for n := range providers {
		names = append(names, n)
	}
	slices.Sort(names)
	return names
}

// NewProvider returns the provider called name with the API base url (the provider's default when empty) and the
// HTTP client hc (one with a 5 s timeout when nil).
func NewProvider(name, url string, hc *http.Client) (Provider, error) {
	p, ok := providers[name]
	if !ok {
		return nil, fmt.Errorf("lookup: unknown provider %q (known: %s)", name, strings.Join(Providers(), ", "))
	}
	if url == "" {
		url = p.defaultURL
	}
	if hc == nil {
		hc = &http.Client{Timeout: timeout}
	}
	return p.build(strings.TrimRight(url, "/"), hc), nil
}

type entry struct {
	v  any // Aircraft or Route; nil for not found
	at time.Time
}

// Client caches a provider's answers for CacheTTL ("not found" too, failures not). It is safe for concurrent use.
type Client struct {
	p    Provider
	name string
	now  func() time.Time

	mu    sync.Mutex
	cache map[string]entry
}

// New returns a caching client for p, reported as name; now defaults to time.Now.
func New(name string, p Provider, now func() time.Time) *Client {
	if now == nil {
		now = time.Now
	}
	return &Client{p: p, name: name, now: now, cache: map[string]entry{}}
}

// Name is the provider's name, e.g. "adsbdb".
func (c *Client) Name() string { return c.name }

// Aircraft looks up icao (6 hex digits); ErrNotFound when the provider doesn't know it.
func (c *Client) Aircraft(ctx context.Context, icao string) (Aircraft, error) {
	icao = strings.ToUpper(icao)
	v, err := c.get("aircraft/"+icao, func() (any, error) { return c.p.Aircraft(ctx, icao) })
	if err != nil {
		return Aircraft{}, err
	}
	return v.(Aircraft), nil
}

// Route looks up callsign; ErrNotFound when the provider doesn't know it.
func (c *Client) Route(ctx context.Context, callsign string) (Route, error) {
	callsign = strings.ToUpper(callsign)
	v, err := c.get("route/"+callsign, func() (any, error) { return c.p.Route(ctx, callsign) })
	if err != nil {
		return Route{}, err
	}
	return v.(Route), nil
}

func (c *Client) get(key string, fetch func() (any, error)) (any, error) {
	now := c.now()
	c.mu.Lock()
	e, ok := c.cache[key]
	c.mu.Unlock()
	if ok && now.Sub(e.at) < CacheTTL {
		if e.v == nil {
			return nil, ErrNotFound
		}
		return e.v, nil
	}
	v, err := fetch()
	if errors.Is(err, ErrNotFound) {
		v = nil
	} else if err != nil {
		return nil, err
	}
	c.mu.Lock()
	if len(c.cache) >= maxCache {
		clear(c.cache)
	}
	c.cache[key] = entry{v: v, at: now}
	c.mu.Unlock()
	return v, err
}

// clip trims v and cuts it to the reference field limit.
func clip(v string) string {
	v = strings.TrimSpace(v)
	if utf8.RuneCountInString(v) <= maxField {
		return v
	}
	return strings.TrimSpace(string([]rune(v)[:maxField]))
}
