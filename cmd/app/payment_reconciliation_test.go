package main

import "testing"

func TestPaymentReconciliationConfiguration(t *testing.T) {
	for _, test := range []struct {
		setting                    string
		create, reconcile, invalid bool
	}{
		{"", false, false, false},
		{"", true, true, false},
		{"true", false, true, false},
		{"false", false, false, false},
		{"false", true, false, true},
		{"unexpected", false, false, true},
	} {
		t.Setenv("SREZ_PAYMENTS_RECONCILIATION_ENABLED", test.setting)
		got, err := reconciliationEnabled(test.create)
		if got != test.reconcile || (err != nil) != test.invalid {
			t.Errorf("setting %q with creation %t yielded %t, %v", test.setting, test.create, got, err)
		}
	}
}
