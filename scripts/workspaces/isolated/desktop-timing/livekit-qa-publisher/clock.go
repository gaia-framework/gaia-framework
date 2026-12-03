package main

import (
	"errors"
	"time"
)

// An IVF timestamp in this fixture doubles as a dependency sequence between
// keyframes. Arrival mode uses monotonic socket arrival as a capture-time proxy.
type qaFrameClock struct {
	fps, firstPTS, previousPTS, lastOffset  uint64
	firstAt, previousAt                     time.Time
	frames                                  int
	corrections                             int
	longestCorrectionMS, arrivalAtLongestMS int64
	mismatchCount                           int
}

func (c *qaFrameClock) next(pts uint64, at time.Time, arrival bool) (uint32, error) {
	if c.frames == 0 {
		c.firstPTS, c.previousPTS = pts, pts
		c.firstAt, c.previousAt = at, at
		c.frames = 1
		return 0, nil
	}
	if pts <= c.previousPTS || at.Before(c.previousAt) {
		return 0, errors.New("non-monotonic QA source")
	}
	if pts-c.firstPTS > c.fps*360 {
		return 0, errors.New("QA source exceeds session duration")
	}
	step := pts - c.previousPTS
	if step > 1 {
		c.corrections++
		mediaGap := time.Duration(step) * time.Second / time.Duration(c.fps)
		arrivalGap := at.Sub(c.previousAt)
		if mediaGap.Milliseconds() > c.longestCorrectionMS {
			c.longestCorrectionMS, c.arrivalAtLongestMS = mediaGap.Milliseconds(), arrivalGap.Milliseconds()
		}
		if mediaGap-arrivalGap > 50*time.Millisecond || arrivalGap-mediaGap > 50*time.Millisecond {
			c.mismatchCount++
		}
	}
	offset := (pts - c.firstPTS) * (90000 / c.fps)
	if arrival {
		elapsed := at.Sub(c.firstAt)
		if elapsed > 6*time.Minute {
			return 0, errors.New("QA arrival clock exceeds session duration")
		}
		offset = uint64(elapsed.Nanoseconds()) * 90000 / uint64(time.Second)
		if offset <= c.lastOffset {
			offset = c.lastOffset + 1
		}
	}
	c.previousPTS, c.previousAt, c.lastOffset = pts, at, offset
	c.frames++
	return uint32(offset), nil
}
