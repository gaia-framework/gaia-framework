package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"time"

	"github.com/livekit/protocol/livekit"
	sdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4"
)

type config struct {
	URL, Token string
	FPS        int
	Clock      string
	ClockStats bool
}

func publish(c config) error {
	if (c.FPS != 30 && c.FPS != 60) || c.Token == "" || (c.Clock != "" && c.Clock != "source" && c.Clock != "arrival") {
		return errors.New("invalid QA session")
	}
	endpoint, err := url.Parse(c.URL)
	if err != nil || endpoint.Scheme != "wss" || endpoint.Hostname() == "" || endpoint.User != nil || endpoint.RawQuery != "" || endpoint.Fragment != "" {
		return errors.New("invalid secure room endpoint")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	room := sdk.NewRoom(&sdk.RoomCallback{OnDisconnected: cancel})
	if err := room.JoinWithContextAndToken(ctx, c.URL, c.Token, sdk.WithAutoSubscribe(false)); err != nil {
		return fmt.Errorf("join: %T", err)
	}
	defer room.Disconnect()
	track, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000}, "desktop", "gaia")
	if err != nil {
		return err
	}
	if _, err = room.LocalParticipant.PublishTrack(track, &sdk.TrackPublicationOptions{Name: "desktop", Source: livekit.TrackSource_SCREEN_SHARE, VideoWidth: 1280, VideoHeight: 800}); err != nil {
		return fmt.Errorf("publish: %T", err)
	}
	f := os.NewFile(3, "authorized-qa-display")
	if f == nil {
		return errors.New("missing QA display socket")
	}
	sock, err := net.FileConn(f)
	f.Close()
	if err != nil {
		return err
	}
	defer sock.Close()
	if _, ok := sock.(*net.UnixConn); !ok {
		return errors.New("expected local display socket")
	}
	go func() { <-ctx.Done(); sock.Close() }()
	reader := bufio.NewReader(sock)
	hdr := make([]byte, 32)
	if _, err = io.ReadFull(reader, hdr); err != nil {
		return err
	}
	order := binary.LittleEndian
	validHeader := string(hdr[:4]) == "DKIF" && order.Uint16(hdr[4:6]) == 0 && order.Uint16(hdr[6:8]) == 32
	validDisplay := string(hdr[8:12]) == "VP80" && order.Uint16(hdr[12:14]) == 1280 && order.Uint16(hdr[14:16]) == 800
	validRate := order.Uint32(hdr[16:20]) == uint32(c.FPS) && order.Uint32(hdr[20:24]) == 1
	if !validHeader || !validDisplay || !validRate {
		return errors.New("invalid source format")
	}
	header := make([]byte, 12)
	buf := make([]byte, 256*1024)
	ready := false
	// Default to the encoder timestamp. Arrival mode is a synthetic QA comparison.
	packetizer := rtp.NewPacketizer(1200, 96, 0, &codecs.VP8Payloader{EnablePictureID: true}, rtp.NewRandomSequencer(), 90000)
	clock := qaFrameClock{fps: uint64(c.FPS)}
	var baseTimestamp uint32
	for {
		sock.SetReadDeadline(time.Now().Add(3 * time.Second))
		if _, err = io.ReadFull(reader, header); err != nil {
			return err
		}
		n := int(binary.LittleEndian.Uint32(header))
		if n < 3 || n > len(buf) {
			return errors.New("invalid source frame")
		}
		if _, err = io.ReadFull(reader, buf[:n]); err != nil {
			return err
		}
		at := time.Now()
		if !ready && buf[0]&1 != 0 {
			continue
		}
		pts := order.Uint64(header[4:12])
		offset, err := clock.next(pts, at, c.Clock == "arrival")
		if err != nil {
			return err
		}
		packets := packetizer.Packetize(buf[:n], 90000/uint32(c.FPS))
		if len(packets) == 0 {
			return errors.New("empty VP8 packet group")
		}
		if !ready {
			baseTimestamp = packets[0].Timestamp
		}
		timestamp := baseTimestamp + offset
		if c.ClockStats && clock.frames%128 == 0 {
			fmt.Printf("QA clock frames=%d jumps=%d mismatches=%d longest_source_ms=%d matching_arrival_ms=%d\n", clock.frames, clock.corrections, clock.mismatchCount, clock.longestCorrectionMS, clock.arrivalAtLongestMS)
		}
		for _, packet := range packets {
			packet.Timestamp = timestamp
			if err = track.WriteRTP(packet); err != nil {
				return err
			}
		}
		if !ready {
			fmt.Println("QA track published")
			ready = true
		}
	}
}

func main() {
	var c config
	if err := json.NewDecoder(io.LimitReader(os.Stdin, 32768)).Decode(&c); err != nil {
		os.Exit(2)
	}
	if err := publish(c); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
