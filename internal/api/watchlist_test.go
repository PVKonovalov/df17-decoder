package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/PVKonovalov/df17-decoder/internal/history"
	"github.com/PVKonovalov/df17-decoder/internal/source"
	"github.com/PVKonovalov/df17-decoder/internal/stats"
	"github.com/PVKonovalov/df17-decoder/internal/tracker"
	"github.com/gorilla/websocket"
)

func TestWatchlist_CRUD(t *testing.T) {
	h := historyHandler(t, true)
	var list []history.WatchEntry
	if code := getJSON(t, h, "/api/watchlist", &list); code != http.StatusOK || list == nil || len(list) != 0 {
		t.Fatalf("empty watchlist: %d %+v", code, list)
	}
	if rec := send(h, http.MethodPut, "/api/watchlist/4840d6", `{"note":" a note "}`); rec.Code != http.StatusOK {
		t.Fatalf("PUT: %d %s", rec.Code, rec.Body)
	}
	if getJSON(t, h, "/api/watchlist", &list); len(list) != 1 || list[0].ICAO != "4840D6" || list[0].Note != "a note" || list[0].Added.IsZero() {
		t.Errorf("watchlist = %+v", list)
	}

	var st history.WatchStats
	if code := getJSON(t, h, "/api/stats/watchlist?from="+hT0.Add(-time.Hour).Format(time.RFC3339)+"&to="+hT0.Add(time.Hour).Format(time.RFC3339), &st); code != http.StatusOK {
		t.Fatalf("stats: %d", code)
	}
	if len(st.Aircraft) != 1 || st.Aircraft[0].Flights != 1 || st.Aircraft[0].Callsign != "KLM1023" || len(st.Recent) != 1 {
		t.Errorf("stats = %+v", st)
	}

	if rec := send(h, http.MethodDelete, "/api/watchlist/4840D6", ""); rec.Code != http.StatusNoContent {
		t.Errorf("DELETE: %d", rec.Code)
	}
	if getJSON(t, h, "/api/watchlist", &list); len(list) != 0 {
		t.Errorf("after delete = %+v", list)
	}
	for _, c := range []struct{ method, path, body string }{
		{http.MethodPut, "/api/watchlist/XYZ", `{}`},
		{http.MethodPut, "/api/watchlist/4840D6", `{"color":"red"}`},
		{http.MethodGet, "/api/stats/watchlist?from=yesterday", ""},
	} {
		if rec := send(h, c.method, c.path, c.body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s %s %s: %d, want 400", c.method, c.path, c.body, rec.Code)
		}
	}
	off := historyHandler(t, false)
	for _, p := range []string{"/api/watchlist", "/api/stats/watchlist"} {
		if rec := send(off, http.MethodGet, p, ""); rec.Code != http.StatusServiceUnavailable {
			t.Errorf("%s without history: %d, want 503", p, rec.Code)
		}
	}
}

func TestWS_Watchlist(t *testing.T) {
	store, err := history.Open(history.Options{File: filepath.Join(t.TempDir(), "h.db")})
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	srv := httptest.NewServer(New(Deps{
		Tracker: tracker.New(tracker.Options{TTL: time.Minute}), Stats: stats.New(time.Now()),
		Source: func() source.StatsSnapshot { return source.StatsSnapshot{} }, History: store,
		StreamInterval: 20 * time.Millisecond,
	}))
	defer srv.Close()
	c, _, err := websocket.DefaultDialer.Dial(wsURL(srv), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()

	next := func() []history.WatchEntry {
		t.Helper()
		for range 50 {
			if m := readWS(t, c); m.Type == "watchlist" {
				var list []history.WatchEntry
				if err := json.Unmarshal(m.Data, &list); err != nil {
					t.Fatal(err)
				}
				return list
			}
		}
		t.Fatal("no watchlist message")
		return nil
	}
	if list := next(); list == nil || len(list) != 0 {
		t.Fatalf("first watchlist = %+v", list)
	}
	if _, err := store.PutWatch(context.Background(), "AB12CD", ""); err != nil {
		t.Fatal(err)
	}
	if list := next(); len(list) != 1 || list[0].ICAO != "AB12CD" {
		t.Errorf("watchlist after put = %+v", list)
	}
}
