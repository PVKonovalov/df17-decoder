package lookup

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const aircraftJSON = `{"response":{"aircraft":{"type":"DR.400 140B Major","icao_type":"dr40","manufacturer":"Robin",
	"mode_s":"39282E","registration":"F-GKBO","registered_owner":"Private"}}}`

const routeJSON = `{"response":{"flightroute":{"callsign":"SWR584H","airline":{"name":"Swiss International Air Lines"},
	"origin":{"icao_code":"LSZH","iata_code":"ZRH","name":"Zürich Airport"},"destination":{"icao_code":"LEVC","iata_code":null,"name":"Valencia Airport"}}}}`

func fake(t *testing.T) (*Client, *atomic.Int32, *time.Time) {
	t.Helper()
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		switch r.URL.Path {
		case "/v0/aircraft/39282E":
			_, _ = w.Write([]byte(aircraftJSON))
		case "/v0/callsign/SWR584H":
			_, _ = w.Write([]byte(routeJSON))
		case "/v0/aircraft/BAD000":
			w.WriteHeader(http.StatusInternalServerError)
		case "/v0/aircraft/SLOW00":
			time.Sleep(200 * time.Millisecond)
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"response":"unknown aircraft"}`))
		}
	}))
	t.Cleanup(srv.Close)
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	p, err := NewProvider("adsbdb", srv.URL+"/v0/", &http.Client{Timeout: 100 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	return New("adsbdb", p, func() time.Time { return now }), &calls, &now
}

func TestAircraft(t *testing.T) {
	c, calls, now := fake(t)
	ctx := context.Background()
	a, err := c.Aircraft(ctx, "39282e")
	want := Aircraft{Registration: "F-GKBO", TypeCode: "DR40", TypeName: "Robin DR.400 140B Major", Operator: "Private"}
	if err != nil || a != want {
		t.Fatalf("Aircraft = %+v, %v; want %+v", a, err, want)
	}
	if _, err := c.Aircraft(ctx, "39282E"); err != nil || calls.Load() != 1 {
		t.Errorf("cached: %v, %d calls", err, calls.Load())
	}
	if _, err := c.Aircraft(ctx, "ABCDEF"); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown: %v", err)
	}
	if _, err := c.Aircraft(ctx, "ABCDEF"); !errors.Is(err, ErrNotFound) || calls.Load() != 2 {
		t.Errorf("not found is cached: %v, %d calls", err, calls.Load())
	}
	*now = now.Add(CacheTTL)
	if _, err := c.Aircraft(ctx, "39282E"); err != nil || calls.Load() != 3 {
		t.Errorf("expired: %v, %d calls", err, calls.Load())
	}
	for _, icao := range []string{"BAD000", "SLOW00"} {
		before := calls.Load()
		_, err := c.Aircraft(ctx, icao)
		if err == nil || errors.Is(err, ErrNotFound) {
			t.Errorf("%s: %v, want a failure", icao, err)
		}
		if _, _ = c.Aircraft(ctx, icao); calls.Load() != before+2 {
			t.Errorf("%s: a failure must not be cached", icao)
		}
	}
}

func TestRoute(t *testing.T) {
	c, _, _ := fake(t)
	r, err := c.Route(context.Background(), "swr584h")
	want := Route{Origin: "LSZH ZRH", Destination: "LEVC", Airline: "Swiss International Air Lines"} // no IATA code: ICAO alone
	if err != nil || r != want {
		t.Fatalf("Route = %+v, %v; want %+v", r, err, want)
	}
	if _, err := c.Route(context.Background(), "NONE1"); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown: %v", err)
	}
}

func TestNewProvider(t *testing.T) {
	if names := Providers(); len(names) != 1 || names[0] != "adsbdb" {
		t.Errorf("Providers = %v", names)
	}
	if _, err := NewProvider("nope", "", nil); err == nil || !strings.Contains(err.Error(), "adsbdb") {
		t.Errorf("unknown provider: %v", err)
	}
	p, err := NewProvider("adsbdb", "", nil)
	if err != nil || p.(*adsbdb).base != adsbdbURL {
		t.Errorf("default URL: %+v, %v", p, err)
	}
}

func TestClip(t *testing.T) {
	if got := clip(" " + strings.Repeat("é", 70)); len([]rune(got)) != maxField {
		t.Errorf("clip = %d runes", len([]rune(got)))
	}
}
