package main

import (
	"encoding/json"
	"errors"
	"math"
	"math/rand"
	"sort"
	"strings"
)

// Recommendations: pick a random handful of the games in your library (the ones you rated highly or
// favourited are more likely to be picked), find what they have in common (their VNDB tags), then ask
// VNDB for well-voted games that share some of those tags and are not in your library yet.
// Every call makes a fresh random pick, so refreshing gives different suggestions.

type Recommendation struct {
	Results []VNDBResult `json:"results"`
	Tags    []string     `json:"tags"`  // the tags the suggestions are based on
	Games   []string     `json:"games"` // the games you liked most
}

type likedGame struct {
	id, title string
	w         float64
}

// seedGames picks up to n library games that have a VNDB id. Every game can be picked; games you rated
// highly, favourited or completed are more likely, ones you rated low less likely.
func seedGames(games []*Game, rng *rand.Rand, n int) []likedGame {
	type pick struct {
		g   likedGame
		key float64
	}
	var all []pick
	for _, g := range games {
		if !reVNID.MatchString(g.VNDBID) {
			continue
		}
		w := 1.0
		if g.Rating >= 7 {
			w += (g.Rating - 5) / 2
		} else if g.Rating > 0 && g.Rating < 5 {
			w = 0.3
		}
		if g.Favorite {
			w++
		}
		if g.Status == "completed" {
			w += 0.5
		}
		// weighted random sampling without replacement (Efraimidis–Spirakis)
		all = append(all, pick{likedGame{strings.ToLower(g.VNDBID), g.Title, w}, math.Pow(rng.Float64(), 1/w)})
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].key > all[j].key })
	if len(all) > n {
		all = all[:n]
	}
	out := make([]likedGame, len(all))
	for i, p := range all {
		out[i] = p.g
	}
	return out
}

type tagScore struct {
	id, name string
	score    float64
	n        int
}

// topTags weighs each tag by how strongly VNDB applies it and how much you liked the game.
func topTags(raw []byte, liked []likedGame) ([]tagScore, error) {
	var p struct {
		Results []struct {
			ID   string `json:"id"`
			Tags []struct {
				ID       string  `json:"id"`
				Name     string  `json:"name"`
				Rating   float64 `json:"rating"`
				Spoiler  int     `json:"spoiler"`
				Category string  `json:"category"`
			} `json:"tags"`
		} `json:"results"`
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, err
	}
	weight := map[string]float64{}
	for _, l := range liked {
		weight[l.id] = l.w
	}
	m := map[string]*tagScore{}
	for _, r := range p.Results {
		for _, t := range r.Tags {
			if t.Spoiler != 0 || t.Category == "tech" || t.Rating < 1.5 || !reTagID.MatchString(t.ID) {
				continue
			}
			ts := m[t.ID]
			if ts == nil {
				ts = &tagScore{id: t.ID, name: t.Name}
				m[t.ID] = ts
			}
			ts.score += weight[r.ID] * t.Rating / 3
			ts.n++
		}
	}
	var out []tagScore
	for _, t := range m {
		if len(liked) < 3 || t.n >= 2 { // with a few games, ignore one-off tags
			out = append(out, *t)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].score != out[j].score {
			return out[i].score > out[j].score
		}
		return out[i].id < out[j].id
	})
	return out, nil
}

func recommend(games []*Game, rng *rand.Rand) (*Recommendation, error) {
	liked := seedGames(games, rng, 8)
	if len(liked) < 1 {
		return nil, errors.New("nothing to base suggestions on yet — add a few visual novels to your library (use “Find on VNDB” on a game so it has a VNDB link) and recommendations will appear")
	}
	var idf []any
	for _, l := range liked {
		idf = append(idf, []any{"id", "=", l.id})
	}
	var filter any = idf[0]
	if len(idf) > 1 {
		filter = append([]any{"or"}, idf...)
	}
	raw, err := vndbPost("/vn", map[string]any{
		"filters": filter, "fields": "id,tags.id,tags.name,tags.rating,tags.spoiler,tags.category", "results": 10,
	})
	if err != nil {
		return nil, err
	}
	tags, err := topTags(raw, liked)
	if err != nil {
		return nil, err
	}
	if len(tags) < 2 {
		return nil, errors.New("couldn't find enough VNDB tags on the games picked this time — try Refresh")
	}
	if len(tags) > 8 {
		tags = tags[:8]
	}
	// a few queries over random pairs of the strongest tags, each on a random page: specific enough to be
	// relevant, different every time
	var pairs [][2]int
	for x := 0; x < len(tags) && x < 6; x++ {
		for y := x + 1; y < len(tags) && y < 6; y++ {
			pairs = append(pairs, [2]int{x, y})
		}
	}
	rng.Shuffle(len(pairs), func(i, j int) { pairs[i], pairs[j] = pairs[j], pairs[i] })
	if len(pairs) > 5 {
		pairs = pairs[:5]
	}
	own := map[string]bool{}
	for _, g := range games {
		own[strings.ToLower(g.VNDBID)] = true
	}
	top := map[string]bool{}
	for _, t := range tags {
		top[t.name] = true
	}
	seen := map[string]bool{}
	var cands []VNDBResult
	for _, pr := range pairs {
		if pr[1] >= len(tags) {
			continue
		}
		f := []any{"and", []any{"tag", "=", tags[pr[0]].id}, []any{"tag", "=", tags[pr[1]].id}, []any{"votecount", ">=", 100}}
		res, _, err := vndbVN(f, "rating", true, 1+rng.Intn(3), 20)
		if err != nil {
			return nil, err
		}
		for _, r := range res {
			if !own[r.ID] && !seen[r.ID] {
				seen[r.ID] = true
				cands = append(cands, r)
			}
		}
	}
	match := func(r VNDBResult) int {
		n := 0
		for _, t := range r.Tags {
			if top[t] {
				n++
			}
		}
		return n
	}
	// relevant ones first, but with enough chance in the order that each refresh looks different
	score := map[string]float64{}
	for _, r := range cands {
		score[r.ID] = float64(match(r)) + rng.Float64()*2.5
	}
	sort.SliceStable(cands, func(i, j int) bool { return score[cands[i].ID] > score[cands[j].ID] })
	if len(cands) > 24 {
		cands = cands[:24]
	}
	if len(cands) == 0 { // an unlucky page: fall back to the first page of the best pair
		if res, _, err := vndbVN([]any{"and", []any{"tag", "=", tags[0].id}, []any{"tag", "=", tags[1].id}, []any{"votecount", ">=", 100}}, "rating", true, 1, 20); err == nil {
			for _, r := range res {
				if !own[r.ID] {
					cands = append(cands, r)
				}
			}
		}
	}
	rec := &Recommendation{Results: cands, Tags: []string{}, Games: []string{}}
	for i, t := range tags {
		if i < 5 {
			rec.Tags = append(rec.Tags, t.name)
		}
	}
	for i, l := range liked {
		if i < 5 {
			rec.Games = append(rec.Games, l.title)
		}
	}
	return rec, nil
}
