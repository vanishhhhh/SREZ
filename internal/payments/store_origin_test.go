package payments

import "testing"

func TestStoreReturnHost(t *testing.T) {
	const root = "https://srez.store/orders"
	s := New(nil, nil, root, "").ReconciliationOnly()
	www := s.ForOrigin("https://www.srez.store")
	if www.returnURL != "https://www.srez.store/orders" || www.CreationEnabled() {
		t.Fatal("wrong www return URL or payment mode")
	}
	for _, origin := range []string{"https://srez.store", "", "https://www.srez.store.example"} {
		if s.ForOrigin(origin).returnURL != root {
			t.Fatal("unexpected override", origin)
		}
	}
}
