package api

import (
	"cmp"
	"net/http"
	"slices"

	"github.com/PVKonovalov/df17-decoder/internal/history"
)

// watchlist serves GET /api/watchlist: the watched aircraft by ICAO address.
func (s *server) watchlist(w http.ResponseWriter, _ *http.Request) {
	if !s.historyStore(w) {
		return
	}
	list, _ := s.History.Watchlist()
	writeJSON(w, http.StatusOK, list)
}

// putWatch serves PUT /api/watchlist/{icao} with {note}: 200 with the entry (added keeps the first time).
func (s *server) putWatch(w http.ResponseWriter, r *http.Request) {
	icao, ok := s.referenceKey(w, r, "icao")
	if !ok {
		return
	}
	var e history.WatchEntry
	if !decodeReference(w, r, &e, map[string]*string{"note": &e.Note}) {
		return
	}
	e, err := s.History.PutWatch(r.Context(), icao, e.Note)
	s.writeReference(w, e, false, err)
}

// deleteWatch serves DELETE /api/watchlist/{icao}: 204, also when it was not watched.
func (s *server) deleteWatch(w http.ResponseWriter, r *http.Request) {
	if icao, ok := s.referenceKey(w, r, "icao"); ok {
		s.writeReference(w, nil, true, s.History.DeleteWatch(r.Context(), icao))
	}
}

// statsWatchlist serves GET /api/stats/watchlist?from=&to=: the watched aircraft (live first, then by last seen)
// with their flights and days in the range, watched aircraft per day in stats.timezone, and their latest flights.
func (s *server) statsWatchlist(w http.ResponseWriter, r *http.Request) {
	if !s.historyStore(w) {
		return
	}
	from, to, err := s.statsRange(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	st, err := s.History.WatchStats(r.Context(), from, to, s.Now())
	if err != nil {
		s.historyError(w, err)
		return
	}
	live := s.liveAircraft()
	for i := range st.Aircraft {
		a := &st.Aircraft[i]
		if l, ok := live[a.ICAO]; ok {
			a.Live = true
			a.LastSeen = new(l.LastSeen.UTC())
			if a.FirstSeen == nil {
				a.FirstSeen = new(l.FirstSeen.UTC())
			}
			a.Callsign = cmp.Or(l.Callsign, a.Callsign)
		}
	}
	slices.SortStableFunc(st.Aircraft, func(a, b history.WatchedAircraft) int {
		return cmp.Compare(boolRank(b.Live), boolRank(a.Live))
	})
	s.markOnTape(st.Recent)
	writeJSON(w, http.StatusOK, st)
}

func boolRank(b bool) int {
	if b {
		return 1
	}
	return 0
}
