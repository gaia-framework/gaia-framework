package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/rtp"
)

const viewer = "a389e4dd-480d-4704-b345-58413deccdd0"

func validConfig() config {
	return config{URL: "wss://media.example.test", Token: "scoped-grant", SubscriberIdentity: viewer, FPS: 30, ExpiresAt: time.Now().Add(time.Second).UnixMilli()}
}
func TestRejectsUnscopedOrExpiredStartup(t *testing.T) {
	for _, change := range []func(*config){
		func(c *config) { c.ExpiresAt = 0 }, func(c *config) { c.URL = "ws://media.test" }, func(c *config) { c.URL = "wss://user@media.test" },
		func(c *config) { c.FPS = 120 }, func(c *config) { c.SubscriberIdentity = "" }, func(c *config) { c.Token = "" },
	} {
		c := validConfig()
		change(&c)
		b, _ := json.Marshal(c)
		err := supervise(bytes.NewReader(b), func(context.Context, config) error { t.Fatal("started publisher"); return nil })
		if err == nil {
			t.Fatal("accepted invalid startup")
		}
	}
}
func TestLeaseExpiryPipeEOFAndRenewal(t *testing.T) {
	for _, mode := range []string{"expiry", "renew-then-close", "bad-heartbeat"} {
		t.Run(mode, func(t *testing.T) {
			r, w := io.Pipe()
			defer r.Close()
			defer w.Close()
			started, closed := make(chan struct{}), make(chan struct{})
			go func() {
				supervise(r, func(ctx context.Context, c config) error {
					close(started)
					<-ctx.Done()
					close(closed)
					return ctx.Err()
				})
			}()
			c := validConfig()
			c.ExpiresAt = time.Now().Add(150 * time.Millisecond).UnixMilli()
			enc := json.NewEncoder(w)
			if err := enc.Encode(c); err != nil {
				t.Fatal(err)
			}
			<-started
			switch mode {
			case "renew-then-close":
				enc.Encode(map[string]any{"expiresAt": time.Now().Add(time.Second).UnixMilli()})
				select {
				case <-closed:
					t.Fatal("stopped despite fresh lease")
				case <-time.After(220 * time.Millisecond):
				}
				w.Close()
			case "bad-heartbeat":
				io.WriteString(w, "{\"token\":\"replacement\"}\n")
			}
			select {
			case <-closed:
			case <-time.After(time.Second):
				t.Fatal("publisher survived loss of original demand")
			}
		})
	}
}
func TestOnlyAssignedSubscriberStartsCapture(t *testing.T) {
	updates := make(chan struct{}, 1)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var ready atomic.Bool
	result := make(chan error, 1)
	go func() {
		result <- waitForViewer(ctx, viewer, func() []string {
			if ready.Load() {
				return []string{viewer}
			}
			return nil
		}, updates)
	}()
	select {
	case <-result:
		t.Fatal("authorized empty room")
	case <-time.After(10 * time.Millisecond):
	}
	ready.Store(true)
	updates <- struct{}{}
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	if waitForViewer(ctx, viewer, func() []string { return []string{"foreign"} }, updates) == nil {
		t.Fatal("foreign subscriber accepted")
	}
	if waitForViewer(ctx, viewer, func() []string { return []string{viewer, "foreign"} }, updates) == nil {
		t.Fatal("second subscriber accepted")
	}
	cancel()
	if waitForViewer(ctx, viewer, func() []string { return []string{viewer} }, updates) == nil {
		t.Fatal("expired room accepted")
	}
}

type receivedPackets []uint32

func (p *receivedPackets) WriteRTP(r *rtp.Packet) error { *p = append(*p, r.Timestamp); return nil }
func ivf(rate int) []byte {
	h := make([]byte, 32)
	copy(h, "DKIF")
	binary.LittleEndian.PutUint16(h[6:], 32)
	copy(h[8:], "VP80")
	binary.LittleEndian.PutUint16(h[12:], 1280)
	binary.LittleEndian.PutUint16(h[14:], 800)
	binary.LittleEndian.PutUint32(h[16:], uint32(rate))
	binary.LittleEndian.PutUint32(h[20:], 1)
	return h
}
func frame(pts uint64, key bool) []byte {
	b := make([]byte, 16)
	binary.LittleEndian.PutUint32(b, 4)
	binary.LittleEndian.PutUint64(b[4:], pts)
	if !key {
		b[12] = 1
	}
	return b
}
func transfer(payload []byte, rate int) (receivedPackets, error) {
	a, b := net.Pipe()
	defer a.Close()
	go func() { defer b.Close(); b.Write(payload) }()
	var rec receivedPackets
	err := forwardIVF(context.Background(), a, rate, &rec)
	return rec, err
}
func TestVideoRatesAndSourceTimestamp(t *testing.T) {
	for _, rate := range []int{12, 30, 60} {
		buf := bytes.NewBuffer(ivf(rate))
		buf.Write(frame(8, false))
		buf.Write(frame(9, true))
		buf.Write(frame(10, false))
		buf.Write(frame(15, true))
		rec, err := transfer(buf.Bytes(), rate)
		if err != io.EOF || len(rec) != 3 || rec[1]-rec[0] != uint32(90000/rate) || rec[2]-rec[0] != uint32(6*90000/rate) {
			t.Fatal(rate, rec, err)
		}
	}
	if rec, err := transfer(append(append(ivf(60), frame(9, true)...), frame(15, false)...), 60); len(rec) != 1 || err == nil {
		t.Fatal("invalid reference chain forwarded")
	}
	if rec, err := transfer(ivf(12), 30); len(rec) != 0 || err == nil {
		t.Fatal("rate mismatch accepted")
	}
	b := ivf(60)
	b = append(b, make([]byte, 12)...)
	binary.LittleEndian.PutUint32(b[32:], maxFrame+1)
	if rec, err := transfer(b, 60); len(rec) != 0 || err == nil {
		t.Fatal("oversize frame accepted")
	}
	c := validConfig()
	c.FPS = 60
	c.LocalCursor = true
	if !strings.HasSuffix(displaySocket(c), "/desktop-video-60-local.sock") {
		t.Fatal("incorrect capture source")
	}
}
