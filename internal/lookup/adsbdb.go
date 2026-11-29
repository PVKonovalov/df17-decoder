package lookup

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

const adsbdbURL = "https://api.adsbdb.com/v0"

// adsbdb is the https://www.adsbdb.com API: GET /aircraft/{icao} and /callsign/{callsign}, the data under "response"
// (a string such as "unknown aircraft" when it has none).
type adsbdb struct {
	base string
	http *http.Client
}

func (p *adsbdb) Aircraft(ctx context.Context, icao string) (Aircraft, error) {
	var r struct {
		Aircraft *struct {
			Type            string `json:"type"`
			ICAOType        string `json:"icao_type"`
			Manufacturer    string `json:"manufacturer"`
			Registration    string `json:"registration"`
			RegisteredOwner string `json:"registered_owner"`
		} `json:"aircraft"`
	}
	if err := p.get(ctx, "aircraft/"+url.PathEscape(icao), &r); err != nil {
		return Aircraft{}, err
	}
	if r.Aircraft == nil {
		return Aircraft{}, ErrNotFound
	}
	a := r.Aircraft
	name := strings.TrimSpace(a.Type)
	if m := strings.TrimSpace(a.Manufacturer); m != "" && !strings.HasPrefix(strings.ToLower(name), strings.ToLower(m)) {
		name = strings.TrimSpace(m + " " + name)
	}
	return Aircraft{
		Registration: clip(strings.ToUpper(a.Registration)),
		TypeCode:     clip(strings.ToUpper(a.ICAOType)),
		TypeName:     clip(name),
		Operator:     clip(a.RegisteredOwner),
	}, nil
}

func (p *adsbdb) Route(ctx context.Context, callsign string) (Route, error) {
	type airport struct {
		ICAO string `json:"icao_code"`
		IATA string `json:"iata_code"`
	}
	var r struct {
		Route *struct {
			Airline *struct {
				Name string `json:"name"`
			} `json:"airline"`
			Origin      *airport `json:"origin"`
			Destination *airport `json:"destination"`
		} `json:"flightroute"`
	}
	if err := p.get(ctx, "callsign/"+url.PathEscape(callsign), &r); err != nil {
		return Route{}, err
	}
	if r.Route == nil {
		return Route{}, ErrNotFound
	}
	end := func(a *airport) string {
		if a == nil {
			return ""
		}
		var parts []string
		for _, v := range []string{strings.ToUpper(strings.TrimSpace(a.ICAO)), strings.ToUpper(strings.TrimSpace(a.IATA))} {
			if v != "" {
				parts = append(parts, v)
			}
		}
		return clip(strings.Join(parts, " "))
	}
	rt := Route{Origin: end(r.Route.Origin), Destination: end(r.Route.Destination)}
	if r.Route.Airline != nil {
		rt.Airline = clip(r.Route.Airline.Name)
	}
	if rt.Origin == "" && rt.Destination == "" {
		return Route{}, ErrNotFound
	}
	return rt, nil
}

// get fetches path and decodes its "response" member into dst; a non-object response leaves dst empty.
func (p *adsbdb) get(ctx context.Context, path string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.base+"/"+path, nil)
	if err != nil {
		return fmt.Errorf("lookup: %w", err)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", userAgent)
	resp, err := p.http.Do(req)
	if err != nil {
		return fmt.Errorf("lookup: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return ErrNotFound
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("lookup: adsbdb answered %s", resp.Status)
	}
	var body struct {
		Response json.RawMessage `json:"response"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxBody)).Decode(&body); err != nil {
		return fmt.Errorf("lookup: %w", err)
	}
	if len(body.Response) == 0 || body.Response[0] != '{' {
		return ErrNotFound
	}
	if err := json.Unmarshal(body.Response, dst); err != nil {
		return fmt.Errorf("lookup: %w", err)
	}
	return nil
}
