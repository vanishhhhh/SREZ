package bitrix24

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"

	i "srez/internal/integration"
)

// Trial is constructed only from a server-side permit and a saved connection.
// There is deliberately no API accepting a buyer, arbitrary rows or an order ID.
type Trial struct {
	Brand, Connection                     int64
	Domain                                string
	Account                               i.AccountID
	Category, Responsible                 int64
	Initial, Work, KeyField, PaymentField string
}

func (t Trial) Fingerprint() string {
	raw, _ := json.Marshal(t)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func (t Trial) example(slot int) (Snapshot, error) {
	if t.Brand <= 0 || t.Connection <= 0 || t.Account == "" || t.Domain == "" || t.Category < 0 || t.Responsible < 0 ||
		t.Initial == "" || t.Work == "" || t.Initial == t.Work || !field.MatchString(t.KeyField) || !field.MatchString(t.PaymentField) || t.PaymentField == t.KeyField {
		return Snapshot{}, failure(i.InvalidConfig)
	}
	s := Snapshot{Key: fmt.Sprintf("srez-09c-test:%d:bitrix24:%s:%d", t.Brand, t.Account, slot),
		Title: fmt.Sprintf("[SREZ TEST] CRM-09C №%d", slot), Payment: "paid", CategoryID: t.Category,
		StageID: t.Initial, KeyField: t.KeyField, ResponsibleID: t.Responsible}
	switch slot {
	case 1:
		s.TotalKopecks = 299999
		s.Items = []SnapshotItem{{"Тестовая футболка", "Белый", "M", [][2]int64{{2, 100000}, {1, 99999}}}}
	case 2:
		s.TotalKopecks = 450000
		s.Items = []SnapshotItem{{"Тестовое худи", "Синий", "L", [][2]int64{{1, 450000}}}}
	default:
		return Snapshot{}, failure(i.InvalidConfig)
	}
	return s, nil
}

func (a *Adapter) trialTarget(t Trial, slot int) (Snapshot, dealTarget, error) {
	host := a.host
	if host == "" {
		host = simulatorHost
	}
	if host != t.Domain {
		return Snapshot{}, dealTarget{}, failure(i.AccountMismatch)
	}
	s, err := t.example(slot)
	return s, dealTarget{t.PaymentField, t.Work}, err
}

func (a *Adapter) ValidateTrial(t Trial) error {
	_, _, err := a.trialTarget(t, 1)
	return err
}

// CheckTrial is read-only. Never infer permission to create from a successful read.
func (a *Adapter) CheckTrial(ctx context.Context, c i.Credentials, t Trial) error {
	s, target, err := a.trialTarget(t, 1)
	if err != nil {
		return err
	}
	return a.checkTarget(ctx, c, s, target)
}

func (a *Adapter) DeliverTrial(ctx context.Context, c i.Credentials, t Trial, slot int, p Progress, save Checkpoint) (string, error) {
	s, target, err := a.trialTarget(t, slot)
	if err != nil {
		return "settings", err
	}
	return a.deliver(ctx, c, s, target, p, save)
}
