package history

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

func TestWatchlist_PutDeleteReload(t *testing.T) {
	now := t0
	file := filepath.Join(t.TempDir(), "h.db")
	s := open(t, file, Options{Now: func() time.Time { return now }})
	ctx := context.Background()

	if list, seq := s.Watchlist(); len(list) != 0 || seq != 0 {
		t.Fatalf("empty watchlist = %v, %d", list, seq)
	}
	if _, err := s.PutWatch(ctx, "ab12cd", "fictional"); err != nil {
		t.Fatal(err)
	}
	now = t0.Add(time.Hour)
	if _, err := s.PutWatch(ctx, "123456", ""); err != nil {
		t.Fatal(err)
	}
	e, err := s.PutWatch(ctx, "AB12CD", "renamed")
	if err != nil || e.Added != t0 || e.Note != "renamed" {
		t.Errorf("re-put = %+v, %v; want added kept at %v", e, err, t0)
	}
	list, seq := s.Watchlist()
	if seq != 3 || len(list) != 2 || list[0].ICAO != "123456" || list[1].ICAO != "AB12CD" {
		t.Errorf("watchlist = %+v, seq %d", list, seq)
	}
	if err := s.DeleteWatch(ctx, "123456"); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteWatch(ctx, "123456"); err != nil || s.WatchSeq() != 4 {
		t.Errorf("second delete: %v, seq %d; want no change", err, s.WatchSeq())
	}
	s.Close()

	s = open(t, file, Options{})
	defer s.Close()
	if list, _ := s.Watchlist(); len(list) != 1 || list[0] != (WatchEntry{ICAO: "AB12CD", Note: "renamed", Added: t0}) {
		t.Errorf("reloaded watchlist = %+v", list)
	}
}

func TestWatchStats(t *testing.T) {
	now := t0.Add(48*time.Hour + 30*time.Minute)
	s := open(t, filepath.Join(t.TempDir(), "h.db"), Options{Now: func() time.Time { return now }, Receiver: &testReceiver})
	defer s.Close()
	ctx := context.Background()

	s.Flight(fl(1, "AB12CD", "FAKE101", true, t0, 10*time.Minute, true))
	s.Flight(fl(2, "AB12CD", "FAKE202", true, now.Add(-20*time.Minute), 10*time.Minute, false))
	s.Flight(fl(3, "738ABC", "", false, now.Add(-20*time.Minute), 10*time.Minute, false))
	writeAll(t, s)
	if _, err := s.db.Exec(`INSERT INTO daily_aircraft(day, icao, adsb) VALUES('2026-11-20', 'AB12CD', 1)`); err != nil {
		t.Fatal(err)
	}
	for _, icao := range []string{"AB12CD", "123456"} {
		if _, err := s.PutWatch(ctx, icao, ""); err != nil {
			t.Fatal(err)
		}
	}

	st, err := s.WatchStats(ctx, t0.Add(-time.Hour), now, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Aircraft) != 2 {
		t.Fatalf("aircraft %+v", st.Aircraft)
	}
	a, never := st.Aircraft[0], st.Aircraft[1]
	if a.ICAO != "AB12CD" || a.Callsign != "FAKE202" || a.TotalFlights != 2 || a.Flights != 2 || a.DaysSeen != 2 ||
		a.FirstSeen == nil || !a.FirstSeen.Equal(t0) || a.LastSeen == nil || !a.LastSeen.Equal(now.Add(-10*time.Minute)) {
		t.Errorf("watched AB12CD = %+v", a)
	}
	if never.ICAO != "123456" || never.LastSeen != nil || never.Flights != 0 || never.DaysSeen != 0 {
		t.Errorf("never seen = %+v", never)
	}
	if len(st.Days) != 3 || st.Days[0] != (WatchDay{Day: "2026-11-20", Aircraft: 1}) || st.Days[1].Aircraft != 0 ||
		st.Days[2] != (WatchDay{Day: "2026-11-22", Aircraft: 1, Partial: true}) {
		t.Errorf("days %+v", st.Days)
	}
	if len(st.Recent) != 2 || st.Recent[0].ID != 2 || st.Recent[1].ID != 1 {
		t.Errorf("recent %+v", st.Recent)
	}

	st, err = s.WatchStats(ctx, now.Add(-time.Hour), now, now)
	if err != nil || st.Aircraft[0].Flights != 1 || st.Aircraft[0].TotalFlights != 2 || len(st.Recent) != 1 {
		t.Errorf("last hour: %+v, %v", st, err)
	}
}
