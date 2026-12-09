package entities

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

var (
	deliveryPostcode = regexp.MustCompile(`^[0-9]{6}$`)
	deliveryPhone    = regexp.MustCompile(`^(?:\+7|7|8)([0-9]{10})$`)
)

// Delivery contains only the checkout snapshot, never the public order projection.
type Delivery struct {
	Region     string `json:"region"`
	City       string `json:"city"`
	Street     string `json:"street"`
	NoStreet   bool   `json:"no_street"`
	House      string `json:"house"`
	Building   string `json:"building"`
	Structure  string `json:"structure"`
	Apartment  string `json:"apartment"`
	PostalCode string `json:"postal_code"`
	Recipient  string `json:"recipient_name"`
	Phone      string `json:"phone"`
	Comment    string `json:"comment"`
}

func (d Delivery) Normalize() (Delivery, error) {
	for _, field := range []struct {
		value    *string
		min, max int
	}{
		{&d.Region, 0, 120}, {&d.City, 1, 120}, {&d.Street, 0, 120}, {&d.House, 1, 32}, {&d.Building, 0, 32},
		{&d.Structure, 0, 32}, {&d.Apartment, 0, 32}, {&d.Recipient, 2, 120}, {&d.Comment, 0, 500},
	} {
		*field.value = strings.TrimSpace(*field.value)
		n := utf8.RuneCountInString(*field.value)
		if n < field.min || n > field.max || strings.ContainsFunc(*field.value, func(r rune) bool {
			return unicode.IsControl(r) && !(field.value == &d.Comment && (r == '\n' || r == '\t'))
		}) {
			return Delivery{}, ErrInvalidValue
		}
	}
	d.PostalCode = strings.TrimSpace(d.PostalCode)
	if d.NoStreet != (d.Street == "") || !deliveryPostcode.MatchString(d.PostalCode) {
		return Delivery{}, ErrInvalidValue
	}
	phone := strings.NewReplacer(" ", "", "-", "", "(", "", ")", "").Replace(d.Phone)
	match := deliveryPhone.FindStringSubmatch(phone)
	if match == nil {
		return Delivery{}, ErrInvalidValue
	}
	d.Phone = "+7" + match[1]
	return d, nil
}
