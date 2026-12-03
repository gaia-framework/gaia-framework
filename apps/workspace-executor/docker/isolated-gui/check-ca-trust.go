// Build-time check of the default Go TLS trust store inside the final GUI image.
package main

import (
	"crypto/x509"
	"encoding/pem"
	"errors"
	"log"
	"os"
	"time"
)

func main() {
	if len(os.Args) != 3 || (os.Args[2] != "trusted" && os.Args[2] != "untrusted") {
		log.Fatal("usage: check-ca-trust <certificate.pem> trusted|untrusted")
	}
	data, err := os.ReadFile(os.Args[1])
	if err != nil {
		log.Fatal(err)
	}
	block, _ := pem.Decode(data)
	if block == nil || block.Type != "CERTIFICATE" {
		log.Fatal("missing certificate")
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		log.Fatal(err)
	}
	// The first public root in a distribution bundle can have expired since
	// packaging. This check concerns trust membership, independent of the clock.
	_, err = cert.Verify(x509.VerifyOptions{
		CurrentTime: cert.NotBefore.Add(time.Minute),
		KeyUsages:   []x509.ExtKeyUsage{x509.ExtKeyUsageAny},
	})
	if os.Args[2] == "trusted" {
		if err != nil {
			log.Fatal(err)
		}
	} else if !errors.As(err, new(x509.UnknownAuthorityError)) {
		log.Fatalf("expected unknown certificate authority, got %v", err)
	}
}
