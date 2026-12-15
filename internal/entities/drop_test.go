package entities

import (
	"testing"
	"time"
)

func TestDropTransitions(t *testing.T) {
	now := time.Unix(100, 0).UTC()
	d := Drop{Status: "draft", DropFields: DropFields{ProductIDs: []int64{1}, ReleaseAt: now.Add(time.Hour)}}
	if d.Transition("schedule", now) != nil || d.Transition("release", now) == nil || d.Transition("release", d.ReleaseAt) != nil || d.Transition("cancel", now) == nil || d.Transition("archive", now) != nil || d.Transition("schedule", now) == nil {
		t.Fatal(d)
	}
}
