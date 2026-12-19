// Command validate-knobs reads an untrusted knobs file and emits only validated assignments.
package main

import (
	"fmt"
	"os"
	"srez/internal/knobs"
)

func main() {
	if err := knobs.Normalize(os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
