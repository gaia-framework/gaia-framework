package main

import (
	"testing"
	"time"
)

func TestMediaAndArrivalClocks(t *testing.T) {
	start := time.Now()
	for _, spec := range []struct {
		arrival bool
		offsets []uint32
	}{
		{false, []uint32{0, 1500, 37500, 39000}},
		{true, []uint32{0, 1800, 3600, 3601}},
	} {
		c := qaFrameClock{fps: 60}
		for i, pts := range []uint64{12000, 12001, 12025, 12026} {
			at := start.Add([]time.Duration{0, 20 * time.Millisecond, 40 * time.Millisecond, 40 * time.Millisecond}[i])
			offset, err := c.next(pts, at, spec.arrival)
			if err != nil || offset != spec.offsets[i] {
				t.Fatalf("arrival=%v frame=%d: got %d, %v", spec.arrival, i, offset, err)
			}
		}
		if c.corrections != 1 || c.mismatchCount != 1 || c.longestCorrectionMS != 400 || c.arrivalAtLongestMS != 20 {
			t.Fatalf("wrong gap counters: %+v", c)
		}
		if _, err := c.next(12026, start.Add(time.Second), spec.arrival); err == nil {
			t.Fatal("duplicate dependency timestamp accepted")
		}
	}
}
