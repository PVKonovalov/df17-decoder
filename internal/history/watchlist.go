package history

import (
	"cmp"
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"
)

// MaxRecentWatched is how many flights WatchStats returns in Recent.
const MaxRecentWatched = 50

// WatchEntry is one aircraft the user watches, keyed by its ICAO address (upper-case hex).
type WatchEntry struct {
	ICAO  string    `json:"icao"`
	Note  string    `json:"note,omitempty"`
	Added time.Time `json:"added"`
}

// watchCache holds the watchlist in memory; seq counts changes so WebSocket connections resend it.
type watchCache struct {
	mu   sync.RWMutex
	list []WatchEntry // by ICAO
	seq  uint64
}

func (s *Store) loadWatchlist() error {
	rows, err := s.db.Query(`SELECT icao, coalesce(note, ''), added FROM watchlist ORDER BY icao`)
	if err != nil {
		return fmt.Errorf("history: watchlist: %w", err)
	}
	defer rows.Close()
	list := []WatchEntry{}
	for rows.Next() {
		var e WatchEntry
		var added int64
		if err := rows.Scan(&e.ICAO, &e.Note, &added); err != nil {
			return fmt.Errorf("history: watchlist: %w", err)
		}
		e.Added = time.UnixMilli(added).UTC()
		list = append(list, e)
	}
	s.watch.list = list
	return rows.Err()
}

// Watchlist returns a copy of the watched aircraft by ICAO address and the change count it belongs to.
func (s *Store) Watchlist() ([]WatchEntry, uint64) {
	s.watch.mu.RLock()
	defer s.watch.mu.RUnlock()
	return slices.Clone(s.watch.list), s.watch.seq
}

// WatchSeq is the watchlist's change count.
func (s *Store) WatchSeq() uint64 {
	s.watch.mu.RLock()
	defer s.watch.mu.RUnlock()
	return s.watch.seq
}

// PutWatch adds icao to the watchlist or replaces its note, keeping the time it was first added, and returns the entry.
func (s *Store) PutWatch(ctx context.Context, icao, note string) (WatchEntry, error) {
	icao = strings.ToUpper(icao)
	s.watch.mu.Lock()
	defer s.watch.mu.Unlock()
	e := WatchEntry{ICAO: icao, Note: note, Added: s.opt.Now().UTC().Truncate(time.Millisecond)}
	i, found := slices.BinarySearchFunc(s.watch.list, icao, func(e WatchEntry, k string) int { return cmp.Compare(e.ICAO, k) })
	if found {
		e.Added = s.watch.list[i].Added
	}
	if _, err := s.db.ExecContext(ctx, `INSERT OR REPLACE INTO watchlist(icao, note, added) VALUES(?, ?, ?)`,
		icao, nullString(note), e.Added.UnixMilli()); err != nil {
		return e, fmt.Errorf("history: watchlist: %w", err)
	}
	if found {
		s.watch.list[i] = e
	} else {
		s.watch.list = slices.Insert(s.watch.list, i, e)
	}
	s.watch.seq++
	return e, nil
}

// DeleteWatch removes icao from the watchlist; a missing one is not an error.
func (s *Store) DeleteWatch(ctx context.Context, icao string) error {
	icao = strings.ToUpper(icao)
	s.watch.mu.Lock()
	defer s.watch.mu.Unlock()
	if _, err := s.db.ExecContext(ctx, `DELETE FROM watchlist WHERE icao = ?`, icao); err != nil {
		return fmt.Errorf("history: watchlist: %w", err)
	}
	if i, found := slices.BinarySearchFunc(s.watch.list, icao, func(e WatchEntry, k string) int { return cmp.Compare(e.ICAO, k) }); found {
		s.watch.list = slices.Delete(s.watch.list, i, i+1)
		s.watch.seq++
	}
	return nil
}

// WatchedAircraft is one watched aircraft in GET /api/stats/watchlist: FirstSeen, LastSeen, TotalFlights and
// Callsign over all time; Flights, DaysSeen and MaxDistanceNm within the range.
type WatchedAircraft struct {
	WatchEntry
	Country       string     `json:"country,omitempty"`
	Callsign      string     `json:"callsign,omitempty"` // of its latest flight with one
	FirstSeen     *time.Time `json:"firstSeen,omitempty"`
	LastSeen      *time.Time `json:"lastSeen,omitempty"`
	TotalFlights  int        `json:"totalFlights"`
	Live          bool       `json:"live"` // set by the API
	Flights       int        `json:"flights"`
	DaysSeen      int        `json:"daysSeen"`
	MaxDistanceNm *float64   `json:"maxDistanceNm,omitempty"`
}

// WatchDay is one local day: how many watched aircraft were seen.
type WatchDay struct {
	Day      string `json:"day"`
	Aircraft int    `json:"aircraft"`
	Partial  bool   `json:"partial"` // today, so far
}

// WatchStats is GET /api/stats/watchlist.
type WatchStats struct {
	Timezone string            `json:"timezone"`
	Aircraft []WatchedAircraft `json:"aircraft"`
	Days     []WatchDay        `json:"days"`
	Recent   []Flight          `json:"recent"` // the latest flights of watched aircraft in the range, newest first
}

// WatchStats returns the watched aircraft (most recently seen first, never seen last) with their numbers in
// [from, to], the watched aircraft seen per local day (Options.Location) from from's day through min(to, today),
// and their latest flights in the range.
func (s *Store) WatchStats(ctx context.Context, from, to, now time.Time) (WatchStats, error) {
	loc := s.location()
	list, _ := s.Watchlist()
	out := WatchStats{Timezone: loc.String(), Aircraft: []WatchedAircraft{}, Days: []WatchDay{}, Recent: []Flight{}}
	if len(list) == 0 {
		return out, nil
	}
	byICAO := map[string]*WatchedAircraft{}
	for _, e := range list {
		out.Aircraft = append(out.Aircraft, WatchedAircraft{WatchEntry: e, Country: country(e.ICAO)})
	}
	for i := range out.Aircraft {
		byICAO[out.Aircraft[i].ICAO] = &out.Aircraft[i]
	}
	if err := s.watchTotals(ctx, byICAO); err != nil {
		return out, err
	}
	lo, hi := from.UnixMilli(), to.UnixMilli()

	rows, err := s.ro.QueryContext(ctx, `SELECT f.icao, count(*), max(f.max_distance_nm) FROM flights f
		JOIN watchlist w ON w.icao = f.icao WHERE f.first_seen <= ? AND f.last_seen >= ? GROUP BY f.icao`, hi, lo)
	if err != nil {
		return out, fmt.Errorf("history: %w", err)
	}
	for rows.Next() {
		var icao string
		var n int
		var maxD sql.NullFloat64
		if err := rows.Scan(&icao, &n, &maxD); err != nil {
			rows.Close()
			return out, fmt.Errorf("history: %w", err)
		}
		if a := byICAO[icao]; a != nil {
			a.Flights, a.MaxDistanceNm = n, nullPtr(maxD.Valid, maxD.Float64)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return out, fmt.Errorf("history: %w", err)
	}

	if out.Days, err = s.watchDays(ctx, from, to, now, byICAO); err != nil {
		return out, err
	}
	if out.Recent, err = s.flightRows(ctx, `SELECT `+flightColumns+` FROM flights f JOIN watchlist w ON w.icao = f.icao
		WHERE f.first_seen <= ? AND f.last_seen >= ? ORDER BY f.first_seen DESC, f.id DESC LIMIT ?`, hi, lo, MaxRecentWatched); err != nil {
		return out, err
	}
	slices.SortStableFunc(out.Aircraft, func(a, b WatchedAircraft) int {
		if a.LastSeen == nil || b.LastSeen == nil {
			return cmp.Compare(boolInt(a.LastSeen == nil), boolInt(b.LastSeen == nil))
		}
		return b.LastSeen.Compare(*a.LastSeen)
	})
	return out, nil
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// watchTotals fills the all-time numbers from aircraft_seen and the stored flights (open ones are not in
// aircraft_seen yet).
func (s *Store) watchTotals(ctx context.Context, byICAO map[string]*WatchedAircraft) error {
	rows, err := s.ro.QueryContext(ctx, `SELECT w.icao, a.first_seen, a.last_seen, coalesce(a.flights, 0),
			coalesce(a.last_callsign, ''), f.first, f.last, coalesce(f.open, 0),
			coalesce((SELECT callsign FROM flights c WHERE c.icao = w.icao AND c.callsign IS NOT NULL
				ORDER BY c.first_seen DESC LIMIT 1), '')
		FROM watchlist w
		LEFT JOIN aircraft_seen a ON a.icao = w.icao
		LEFT JOIN (SELECT icao, min(first_seen) AS first, max(last_seen) AS last, sum(closed = 0) AS open
			FROM flights WHERE icao IN (SELECT icao FROM watchlist) GROUP BY icao) f ON f.icao = w.icao`)
	if err != nil {
		return fmt.Errorf("history: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var icao, seenCallsign, flightCallsign string
		var seenFirst, seenLast, first, last sql.NullInt64
		var seenFlights, open int
		if err := rows.Scan(&icao, &seenFirst, &seenLast, &seenFlights, &seenCallsign, &first, &last, &open, &flightCallsign); err != nil {
			return fmt.Errorf("history: %w", err)
		}
		a := byICAO[icao]
		if a == nil {
			continue
		}
		if seenFirst.Valid || first.Valid {
			a.FirstSeen = new(time.UnixMilli(minValid(seenFirst, first)).UTC())
			a.LastSeen = new(time.UnixMilli(max(seenLast.Int64, last.Int64)).UTC())
		}
		a.TotalFlights = seenFlights + open
		a.Callsign = cmp.Or(flightCallsign, seenCallsign)
	}
	return rows.Err()
}

// watchDays counts the watched aircraft per local day from daily_aircraft, plus the hours not rolled up yet
// (the current and the previous one) from the flights, and sets DaysSeen.
func (s *Store) watchDays(ctx context.Context, from, to, now time.Time, byICAO map[string]*WatchedAircraft) ([]WatchDay, error) {
	loc := s.location()
	days := []WatchDay{}
	var oldest sql.NullInt64
	if err := s.ro.QueryRowContext(ctx, `SELECT min(m) FROM (SELECT min(first_seen) AS m FROM aircraft_seen
		UNION ALL SELECT min(first_seen) FROM flights)`).Scan(&oldest); err != nil {
		return days, fmt.Errorf("history: %w", err)
	}
	if !oldest.Valid {
		return days, nil
	}
	first := max(dayOf(from, loc), dayOf(time.UnixMilli(oldest.Int64), loc))
	today := dayOf(now, loc)
	last := min(dayOf(to, loc), today)
	if first > last {
		return days, nil
	}
	seen := map[dayICAO]bool{}
	rows, err := s.ro.QueryContext(ctx, `SELECT d.day, d.icao FROM daily_aircraft d JOIN watchlist w ON w.icao = d.icao
		WHERE d.day >= ? AND d.day <= ?`, first, last)
	if err != nil {
		return days, fmt.Errorf("history: %w", err)
	}
	for rows.Next() {
		var k dayICAO
		if err := rows.Scan(&k.day, &k.icao); err != nil {
			rows.Close()
			return days, fmt.Errorf("history: %w", err)
		}
		seen[k] = true
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return days, fmt.Errorf("history: %w", err)
	}
	lo := now.UTC().Truncate(time.Hour).Add(-time.Hour).UnixMilli()
	hi := now.UnixMilli()
	rows, err = s.ro.QueryContext(ctx, `SELECT f.icao, f.first_seen, f.last_seen FROM flights f
		JOIN watchlist w ON w.icao = f.icao WHERE f.first_seen <= ? AND f.last_seen >= ?`, hi, lo)
	if err != nil {
		return days, fmt.Errorf("history: %w", err)
	}
	for rows.Next() {
		var icao string
		var f, l int64
		if err := rows.Scan(&icao, &f, &l); err != nil {
			rows.Close()
			return days, fmt.Errorf("history: %w", err)
		}
		addDays(seen, icao, false, max(f, lo), min(l, hi), loc, first)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return days, fmt.Errorf("history: %w", err)
	}

	perDay := map[string]int{}
	for k := range seen {
		if k.day < first || k.day > last {
			continue
		}
		perDay[k.day]++
		if a := byICAO[k.icao]; a != nil {
			a.DaysSeen++
		}
	}
	start, _ := time.ParseInLocation(time.DateOnly, first, loc)
	for d := start.Add(12 * time.Hour); ; d = d.AddDate(0, 0, 1) {
		day := d.Format(time.DateOnly)
		if day > last {
			break
		}
		days = append(days, WatchDay{Day: day, Aircraft: perDay[day], Partial: day == today})
	}
	return days, nil
}
