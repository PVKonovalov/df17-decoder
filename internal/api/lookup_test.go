package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"github.com/PVKonovalov/df17-decoder/internal/history"
	"github.com/PVKonovalov/df17-decoder/internal/lookup"
	"github.com/PVKonovalov/df17-decoder/internal/source"
	"github.com/PVKonovalov/df17-decoder/internal/stats"
	"github.com/PVKonovalov/df17-decoder/internal/tracker"
)

type fakeProvider struct{ fail bool }

func (p fakeProvider) Aircraft(_ context.Context, icao string) (lookup.Aircraft, error) {
	switch {
	case p.fail:
		return lookup.Aircraft{}, errors.New("down")
	case icao != "39282E":
		return lookup.Aircraft{}, lookup.ErrNotFound
	}
	return lookup.Aircraft{Registration: "F-GKBO", TypeCode: "DR40", TypeName: "Robin DR.400 140B Major", Operator: "Private"}, nil
}

func (p fakeProvider) Route(_ context.Context, callsign string) (lookup.Route, error) {
	if callsign != "SWR584H" {
		return lookup.Route{}, lookup.ErrNotFound
	}
	return lookup.Route{Origin: "LSZH ZRH", Destination: "LEVC VLC", Airline: "Swiss"}, nil
}

func lookupHandler(t *testing.T, p lookup.Provider) (http.Handler, *history.Store) {
	t.Helper()
	store, err := history.Open(history.Options{File: filepath.Join(t.TempDir(), "h.db")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	d := Deps{
		Tracker: tracker.New(tracker.Options{TTL: time.Minute}), Stats: stats.New(time.Now()),
		Source: func() source.StatsSnapshot { return source.StatsSnapshot{} }, History: store,
	}
	if p != nil {
		d.Lookup = lookup.New("fake", p, nil)
	}
	return New(d), store
}

func TestLookup_AircraftStoresNothing(t *testing.T) {
	h, store := lookupHandler(t, fakeProvider{})
	var got LookupAircraftResponse
	if code := getJSON(t, h, "/api/lookup/aircraft/39282e", &got); code != http.StatusOK {
		t.Fatalf("GET: %d", code)
	}
	if got.Provider != "fake" || !got.Found || got.Aircraft.Registration != "F-GKBO" || got.Aircraft.TypeName != "Robin DR.400 140B Major" {
		t.Errorf("response %+v", got)
	}
	if _, err := store.AircraftInfo(context.Background(), "39282E"); !errors.Is(err, history.ErrNoReference) {
		t.Errorf("a lookup stored something: %v", err)
	}
	var none LookupAircraftResponse
	if code := getJSON(t, h, "/api/lookup/aircraft/ABCDEF", &none); code != http.StatusOK || none.Found || none.Aircraft.Registration != "" {
		t.Errorf("unknown: %d %+v (not found is an answer, not a 404)", code, none)
	}
	if rec := send(h, http.MethodGet, "/api/lookup/aircraft/XYZ", ""); rec.Code != http.StatusBadRequest {
		t.Errorf("bad icao: %d", rec.Code)
	}
	if rec := send(h, http.MethodPost, "/api/lookup/aircraft/39282E", ""); rec.Code == http.StatusOK {
		t.Errorf("POST is not a lookup: %d", rec.Code)
	}
}

func TestLookup_Route(t *testing.T) {
	h, _ := lookupHandler(t, fakeProvider{})
	rec := send(h, http.MethodGet, "/api/lookup/routes/swr584h", "")
	var got LookupRouteResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &got) != nil {
		t.Fatalf("GET: %d %s", rec.Code, rec.Body)
	}
	if got.Route.Origin != "LSZH ZRH" || got.Route.Destination != "LEVC VLC" || got.Route.Airline != "Swiss" {
		t.Errorf("response %+v", got)
	}
	var none LookupRouteResponse
	if code := getJSON(t, h, "/api/lookup/routes/NONE1", &none); code != http.StatusOK || none.Found {
		t.Errorf("unknown: %d %+v", code, none)
	}
}

func TestLookup_DisabledAndFailing(t *testing.T) {
	off, _ := lookupHandler(t, nil)
	if rec := send(off, http.MethodGet, "/api/lookup/aircraft/39282E", ""); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("disabled: %d", rec.Code)
	}
	var st map[string]any
	if getJSON(t, off, "/api/stats", &st); st["lookup"] != nil {
		t.Errorf("stats lookup without a provider: %v", st["lookup"])
	}
	down, _ := lookupHandler(t, fakeProvider{fail: true})
	if rec := send(down, http.MethodGet, "/api/lookup/aircraft/39282E", ""); rec.Code != http.StatusBadGateway {
		t.Errorf("failing provider: %d", rec.Code)
	}
	if getJSON(t, down, "/api/stats", &st); st["lookup"] != "fake" {
		t.Errorf("stats lookup = %v", st["lookup"])
	}
	if rec := send(historyHandler(t, false), http.MethodGet, "/api/lookup/aircraft/39282E", ""); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("without history: %d", rec.Code)
	}
}
