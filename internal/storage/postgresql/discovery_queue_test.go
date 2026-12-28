package postgresql

import (
	"sync"
	"testing"
	"time"
)

func TestDiscoveryQueueSaturation(t *testing.T) {
	d := NewDiscovery(nil, false)
	var group sync.WaitGroup
	for range 16 {
		group.Go(func() {
			for range 256 {
				d.enqueue(discoveryAction{user: 1, product: 2, kind: "cart_added"})
			}
		})
	}
	done := make(chan struct{})
	go func() { group.Wait(); close(done) }()
	select {
	case <-done:
		if len(d.actions) != 1024 || d.dropped.Load() != 3072 || d.environment != "unclassified" {
			t.Fatal("unexpected queue accounting or environment")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("blocked producer")
	}
}
