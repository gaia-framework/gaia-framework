// The trusted supervisor supplies room credentials on stdin. The encoder runs in
// the isolated workload and can only write video to its private display socket.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"os"
	"regexp"
	"time"
)

const maxLease = 3 * time.Second

var uuid = regexp.MustCompile("^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$")

type config struct {
	URL                string `json:"url"`
	Token              string `json:"token"`
	SubscriberIdentity string `json:"subscriberIdentity"`
	FPS                int    `json:"frameRate"`
	LocalCursor        bool   `json:"localCursor"`
	ExpiresAt          int64  `json:"expiresAt"`
}

func (c config) valid() bool {
	u, err := url.Parse(c.URL)
	return err == nil && u.Scheme == "wss" && u.Hostname() != "" && u.User == nil &&
		u.RawQuery == "" && !u.ForceQuery && u.Fragment == "" && len(c.URL) <= 2048 &&
		len(c.Token) > 0 && len(c.Token) <= 16384 && uuid.MatchString(c.SubscriberIdentity) &&
		(c.FPS == 12 || c.FPS == 30 || c.FPS == 60)
}

func parse(line []byte, dest any) error {
	d := json.NewDecoder(bytes.NewReader(line))
	d.DisallowUnknownFields()
	if err := d.Decode(dest); err != nil {
		return err
	}
	if d.Decode(new(any)) != io.EOF {
		return errors.New("invalid supervisor frame")
	}
	return nil
}

func leaseDuration(expiry int64) time.Duration {
	return min(time.Until(time.UnixMilli(expiry)), maxLease)
}

// The child independently expires even if its supervisor is frozen. EOF,
// malformed renewals and a late heartbeat all permanently end this publisher.
func supervise(input io.Reader, publish func(context.Context, config) error) error {
	scanner := bufio.NewScanner(input)
	scanner.Buffer(make([]byte, 4096), 32768)
	var c config
	if !scanner.Scan() || parse(scanner.Bytes(), &c) != nil || !c.valid() || leaseDuration(c.ExpiresAt) <= 0 {
		return errors.New("invalid desktop publication")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	leases := make(chan int64)
	go func() {
		defer close(leases)
		for scanner.Scan() {
			var next struct {
				ExpiresAt int64 `json:"expiresAt"`
			}
			if parse(scanner.Bytes(), &next) != nil || leaseDuration(next.ExpiresAt) <= 0 {
				return
			}
			select {
			case leases <- next.ExpiresAt:
			case <-ctx.Done():
				return
			}
		}
	}()
	go func() {
		defer cancel()
		expiry := time.Now().Add(leaseDuration(c.ExpiresAt))
		timer := time.NewTimer(time.Until(expiry))
		defer timer.Stop()
		for {
			select {
			case next, ok := <-leases:
				if !ok || !time.Now().Before(expiry) || leaseDuration(next) <= 0 {
					return
				}
				expiry = time.Now().Add(leaseDuration(next))
				timer.Reset(time.Until(expiry))
			case <-timer.C:
				return
			case <-ctx.Done():
				return
			}
		}
	}()
	return publish(ctx, c)
}

func main() {
	if supervise(os.Stdin, publishDesktop) != nil {
		os.Exit(1)
	}
}
