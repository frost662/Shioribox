package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAnimeAccess(t *testing.T) {
	d := t.TempDir()
	st, _ := newStore(d)
	a := &App{store: st, dataDir: d}
	mux := http.NewServeMux()
	a.animeAccessRoutes(mux)
	call := func(method, body string) int {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(method, "/api/anime-access", strings.NewReader(body)))
		return rec.Code
	}
	on := func() (v bool) { st.View(func(l *Library) { v = l.Settings.AnimeUnlocked }); return }
	if on() {
		t.Fatal("must start locked")
	}
	if call("POST", `{"code":"Hidden Objects"}`) != 403 || on() {
		t.Fatal("wrong code accepted")
	}
	if call("POST", `{"code":"  hidden OBJECT game "}`) != 200 || !on() {
		t.Fatal("right code refused")
	}
	if call("DELETE", ``) != 200 || on() {
		t.Fatal("lock failed")
	}
}
