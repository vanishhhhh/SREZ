package handler

import (
	"testing"
	"time"
)

func TestWebhookBudgetRecoversAfterExhaustion(t *testing.T) {
	var b webhookBudget
	now := time.Now()
	for i := 0; i < 32; i++ {
		if !b.take(now) {
			t.Fatalf("rejected admission %d", i)
		}
	}
	if b.take(now.Add(999 * time.Millisecond)) {
		t.Fatal("webhook budget exceeded")
	}
	if !b.take(now.Add(time.Second)) {
		t.Fatal("budget did not recover")
	}
}
