package api

import (
	"errors"
	"net/http"

	"github.com/PVKonovalov/df17-decoder/internal/lookup"
)

// LookupAircraftResponse is GET /api/lookup/aircraft/{icao}: what the provider knows about the airframe; found is
// false (and aircraft empty) when it knows nothing, which is an answer, not an error.
type LookupAircraftResponse struct {
	Provider string          `json:"provider"`
	Found    bool            `json:"found"`
	Aircraft lookup.Aircraft `json:"aircraft"`
}

// LookupRouteResponse is GET /api/lookup/routes/{callsign}: what the provider knows about the flight, as above.
type LookupRouteResponse struct {
	Provider string       `json:"provider"`
	Found    bool         `json:"found"`
	Route    lookup.Route `json:"route"`
}

// lookupReady writes a 503 when the lookup is off.
func (s *server) lookupReady(w http.ResponseWriter) bool {
	if s.Lookup == nil {
		writeError(w, http.StatusServiceUnavailable, "lookups are disabled (lookup.enabled)")
		return false
	}
	return true
}

// lookupFailed answers a failed lookup with a 502; not found is no failure (false).
func (s *server) lookupFailed(w http.ResponseWriter, key string, err error) bool {
	if err == nil || errors.Is(err, lookup.ErrNotFound) {
		return false
	}
	s.Logger.Warn("lookup", "provider", s.Lookup.Name(), "key", key, "err", err)
	writeError(w, http.StatusBadGateway, s.Lookup.Name()+" lookup failed")
	return true
}

// lookupAircraft serves GET /api/lookup/aircraft/{icao}: the airframe's registration, type and operator from the
// configured provider. Nothing is stored; the reference editor fills its empty inputs with them.
func (s *server) lookupAircraft(w http.ResponseWriter, r *http.Request) {
	icao, ok := s.referenceKey(w, r, "icao")
	if !ok || !s.lookupReady(w) {
		return
	}
	a, err := s.Lookup.Aircraft(r.Context(), icao)
	if s.lookupFailed(w, icao, err) {
		return
	}
	writeJSON(w, http.StatusOK, LookupAircraftResponse{Provider: s.Lookup.Name(), Found: err == nil, Aircraft: a})
}

// lookupRoute serves GET /api/lookup/routes/{callsign}: the flight's origin, destination (airport codes, "LLBG TLV")
// and airline from the configured provider. Nothing is stored.
func (s *server) lookupRoute(w http.ResponseWriter, r *http.Request) {
	cs, ok := s.referenceKey(w, r, "callsign")
	if !ok || !s.lookupReady(w) {
		return
	}
	rt, err := s.Lookup.Route(r.Context(), cs)
	if s.lookupFailed(w, cs, err) {
		return
	}
	writeJSON(w, http.StatusOK, LookupRouteResponse{Provider: s.Lookup.Name(), Found: err == nil, Route: rt})
}
