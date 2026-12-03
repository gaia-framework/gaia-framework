package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"strconv"
	"sync"
	"time"

	"github.com/livekit/protocol/livekit"
	sdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4"
)

const maxFrame = 256 * 1024

func displaySocket(c config) string {
	suffix := ""
	if c.FPS != 12 {
		suffix = "-" + strconv.Itoa(c.FPS)
	}
	if c.LocalCursor {
		suffix += "-local"
	}
	return "/run/gaia-action/desktop-video" + suffix + ".sock"
}

func publishDesktop(parent context.Context, c config) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	participantsChanged := make(chan struct{}, 1)
	changed := func(p *sdk.RemoteParticipant) {
		if p.Identity() != c.SubscriberIdentity {
			cancel()
			return
		}
		select {
		case participantsChanged <- struct{}{}:
		default:
		}
	}
	room := sdk.NewRoom(&sdk.RoomCallback{
		OnParticipantConnected:    changed,
		OnParticipantDisconnected: func(*sdk.RemoteParticipant) { cancel() },
		OnDisconnected:            cancel, OnReconnecting: cancel,
		OnRoomMoved: func(string, string) { cancel() },
	})
	if err := room.JoinWithContextAndToken(ctx, c.URL, c.Token, sdk.WithAutoSubscribe(false)); err != nil {
		return err
	}
	disconnect := sync.OnceFunc(room.Disconnect)
	cancelRoom := context.AfterFunc(ctx, disconnect)
	defer cancelRoom()
	defer disconnect()
	// Include subscribers that joined just before the publisher. A room accepts
	// one assigned viewer, and departure ends this publication even on reconnect.
	viewers := func() []string {
		peers := room.GetRemoteParticipants()
		ids := make([]string, len(peers))
		for i, p := range peers {
			ids[i] = p.Identity()
		}
		return ids
	}
	if err := waitForViewer(ctx, c.SubscriberIdentity, viewers, participantsChanged); err != nil {
		return err
	}
	track, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000}, "desktop", "gaia")
	if err != nil {
		return err
	}
	if _, err = room.LocalParticipant.PublishTrack(track, &sdk.TrackPublicationOptions{Name: "desktop", Source: livekit.TrackSource_SCREEN_SHARE, VideoWidth: 1280, VideoHeight: 800}); err != nil {
		return err
	}
	dialer := new(net.Dialer)
	sock, err := dialer.DialContext(ctx, "unix", displaySocket(c))
	if err != nil {
		return err
	}
	defer sock.Close()
	stop := context.AfterFunc(ctx, func() { sock.Close() })
	defer stop()
	return forwardIVF(ctx, sock, c.FPS, track)
}

type rtpWriter interface{ WriteRTP(*rtp.Packet) error }

func waitForViewer(ctx context.Context, viewer string, identities func() []string, changed <-chan struct{}) error {
	for {
		peers := identities()
		if len(peers) > 1 || (len(peers) == 1 && peers[0] != viewer) {
			return errors.New("unexpected desktop room participant")
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if len(peers) == 1 {
			return nil
		}
		select {
		case <-changed:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

func readIVFHeader(reader *bufio.Reader, fps int) error {
	var header [32]byte
	le := binary.LittleEndian
	if _, err := io.ReadFull(reader, header[:]); err != nil {
		return err
	}
	if string(header[:4]) != "DKIF" || le.Uint16(header[4:]) != 0 || le.Uint16(header[6:]) != 32 || string(header[8:12]) != "VP80" ||
		le.Uint16(header[12:]) != 1280 || le.Uint16(header[14:]) != 800 || le.Uint32(header[16:]) != uint32(fps) || le.Uint32(header[20:]) != 1 {
		return errors.New("unexpected desktop video format")
	}
	return nil
}

func readIVFFrame(reader *bufio.Reader, buf []byte) (uint64, []byte, error) {
	var header [12]byte
	if _, err := io.ReadFull(reader, header[:]); err != nil {
		return 0, nil, err
	}
	size := binary.LittleEndian.Uint32(header[:])
	if size < 3 || size > maxFrame {
		return 0, nil, errors.New("invalid desktop frame length")
	}
	frame := buf[:size]
	if _, err := io.ReadFull(reader, frame); err != nil {
		return 0, nil, err
	}
	return binary.LittleEndian.Uint64(header[4:]), frame, nil
}

func writeDesktopPackets(ctx context.Context, out rtpWriter, packets []*rtp.Packet, timestamp uint32) error {
	for _, p := range packets {
		p.Timestamp = timestamp
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := out.WriteRTP(p); err != nil {
			return err
		}
	}
	return nil
}

func forwardIVF(ctx context.Context, sock net.Conn, fps int, out rtpWriter) error {
	reader := bufio.NewReader(sock)
	sock.SetReadDeadline(time.Now().Add(maxLease))
	if err := readIVFHeader(reader, fps); err != nil {
		return err
	}
	packetizer := rtp.NewPacketizer(1200, 96, 0, &codecs.VP8Payloader{EnablePictureID: true}, rtp.NewRandomSequencer(), 90000)
	buf := make([]byte, maxFrame)
	step := uint32(90000 / fps)
	haveKey := false
	var first, previous uint64
	var base uint32
	for ctx.Err() == nil {
		sock.SetReadDeadline(time.Now().Add(maxLease))
		pts, frame, err := readIVFFrame(reader, buf)
		if err != nil {
			return err
		}
		key := frame[0]&1 == 0
		if !haveKey && !key {
			continue
		}
		if haveKey && (pts <= previous || (!key && pts != previous+1)) {
			return errors.New("invalid desktop prediction chain")
		}
		packets := packetizer.Packetize(frame, step)
		if len(packets) == 0 {
			return errors.New("empty desktop frame")
		}
		if !haveKey {
			first = pts
			base = packets[0].Timestamp
			haveKey = true
		}
		previous = pts
		// The original capture clock also preserves corrections on keyframes.
		// RTP wraps at 32 bits, including during long-running owner sessions.
		timestamp := base + uint32(pts-first)*step
		if err := writeDesktopPackets(ctx, out, packets, timestamp); err != nil {
			return err
		}
	}
	return ctx.Err()
}
