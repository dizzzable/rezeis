// Offline reference image. No database or application secrets needed.
package main

import (
	"encoding/json"
	"net/http"
	"os"
	"time"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "health" {
		c := http.Client{Timeout: time.Second}
		r, err := c.Get("http://127.0.0.1:8080/health")
		if err != nil || r.StatusCode != http.StatusOK {
			os.Exit(1)
		}
		r.Body.Close()
		return
	}
	for _, k := range []string{"SDK60_ADMIN", "SDK60_CONTROL", "SDK60_DB_APP", "SDK60_READER", "SDK60_WEBHOOK", "SDK60_BACKUP"} {
		if _, present := os.LookupEnv(k); present {
			os.Exit(1)
		}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	mux.HandleFunc("GET /v1/info", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(map[string]any{"runtime": "go", "utc": time.Now().UTC().Format(time.RFC3339)})
	})
	server := http.Server{Addr: ":8080", Handler: mux, MaxHeaderBytes: 8192, ReadTimeout: 4 * time.Second, WriteTimeout: 4 * time.Second, IdleTimeout: 5 * time.Second}
	if server.ListenAndServe() != nil {
		os.Exit(1)
	}
}
