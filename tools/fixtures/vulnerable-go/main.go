// Test fixture: links an old golang.org/x/crypto so that the binary embeds a known-vulnerable module.
package main

import (
	"fmt"

	"golang.org/x/crypto/ssh"
)

func main() { fmt.Println(ssh.Password("x") != nil) }
