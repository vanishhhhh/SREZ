package handler

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"reflect"
	"strings"
)

var errCanonicalJSON = errors.New("invalid JSON structure")

// encoding/json supports case-insensitive field matching and duplicate keys.
// Strict input contracts use one canonical representation.
func checkCanonicalJSON(body []byte, target any) error {
	d := json.NewDecoder(bytes.NewReader(body))
	d.UseNumber()
	if err := checkCanonicalValue(d, reflect.TypeOf(target), 0); err != nil {
		return err
	}
	if _, err := d.Token(); err != io.EOF {
		return errCanonicalJSON
	}
	return nil
}

func checkCanonicalValue(d *json.Decoder, shape reflect.Type, depth int) error {
	if depth > 16 {
		return errCanonicalJSON
	}
	for shape.Kind() == reflect.Pointer {
		shape = shape.Elem()
	}
	token, err := d.Token()
	if err != nil {
		return err
	}
	switch token {
	case json.Delim('{'):
		if shape.Kind() != reflect.Struct {
			return errCanonicalJSON
		}
		fields := make(map[string]reflect.Type, shape.NumField())
		for i := 0; i < shape.NumField(); i++ {
			field := shape.Field(i)
			key, _, _ := strings.Cut(field.Tag.Get("json"), ",")
			if key != "" && key != "-" {
				fields[key] = field.Type
			}
		}
		for d.More() {
			token, err = d.Token()
			key, ok := token.(string)
			child := fields[key]
			if err != nil || !ok || child == nil {
				return errCanonicalJSON
			}
			delete(fields, key)
			if err = checkCanonicalValue(d, child, depth+1); err != nil {
				return err
			}
		}
		if end, e := d.Token(); e != nil || end != json.Delim('}') {
			return errCanonicalJSON
		}
	case json.Delim('['):
		if shape.Kind() != reflect.Slice && shape.Kind() != reflect.Array {
			return errCanonicalJSON
		}
		for d.More() {
			if err = checkCanonicalValue(d, shape.Elem(), depth+1); err != nil {
				return err
			}
		}
		if end, e := d.Token(); e != nil || end != json.Delim(']') {
			return errCanonicalJSON
		}
	}
	return nil
}
