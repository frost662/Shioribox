package main

// The Anime page in the sidebar is hidden until a certain VNDB tag is added as a filter on the Discover page.
// The tag's name is not stored in the program, only its SHA-256, and "unlocked" lasts only until the app is closed (it is cleared at every start).
// This keeps other people who use the app from stumbling onto the page; it is a light lock, not strong
// security. The Anime tab inside a visual novel's details is not affected.

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"net/http"
	"strings"
)

const animeCodeHash = "d9c955e98ba8fe1b1c514ef2e5f0e658fc054582fd9cff3c7d18daa8a7abde06"

func animeCodeOK(code string) bool {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(code))))
	want, _ := hex.DecodeString(animeCodeHash)
	return subtle.ConstantTimeCompare(sum[:], want) == 1
}

func (a *App) animeAccessRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/anime-access", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Code string `json:"code"`
		}
		if err := decode(r, &in); err != nil {
			fail(w, 400, "bad request")
			return
		}
		if !animeCodeOK(in.Code) {
			fail(w, 403, "no") // every tag added on Discover is checked, so this has to be cheap and quiet
			return
		}
		a.store.Update(func(l *Library) error { l.Settings.AnimeUnlocked = true; return nil })
		writeJSON(w, 200, map[string]any{"unlocked": true})
	})
	mux.HandleFunc("DELETE /api/anime-access", func(w http.ResponseWriter, r *http.Request) {
		a.store.Update(func(l *Library) error { l.Settings.AnimeUnlocked = false; return nil })
		writeJSON(w, 200, map[string]any{"unlocked": false})
	})
}
