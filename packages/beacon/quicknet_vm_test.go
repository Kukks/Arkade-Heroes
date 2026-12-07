package beacon_test

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/btcsuite/btcd/wire/v2"
	bls12381 "github.com/consensys/gnark-crypto/ecc/bls12-381"
)

func TestQuicknetVerifier(t *testing.T) {
	data, err := os.ReadFile("vectors/quicknet.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		PublicKey string
		Signature string
		Round     int64
	}
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	key, err := hex.DecodeString(fixture.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	signature, err := hex.DecodeString(fixture.Signature)
	if err != nil {
		t.Fatal(err)
	}

	infinity := make([]byte, 48)
	infinity[0] = 0xc0
	uncompressed := slices.Clone(signature)
	uncompressed[0] &^= 0x80
	outOfField := make([]byte, 48)
	for i := range outOfField {
		outOfField[i] = 0xff
	}
	outOfField[0] = 0x9f
	negated := slices.Clone(signature)
	negated[0] ^= 0x20

	contract := vmtest.Compile(t, "contracts/quicknet_example.ark")
	server, emulator := vmtest.FixedPublicKey(1), vmtest.FixedPublicKey(2)
	type testCase struct {
		name      string
		key, sig  []byte
		round     int64
		wantError string
	}
	_, _, _, g2 := bls12381.Generators()
	otherKey := g2.Bytes()
	tests := []testCase{
		{"recorded Quicknet round", key, signature, fixture.Round, ""},
		{"wrong round", key, signature, fixture.Round + 1, "OP_CHECKSIGFROMSTACK"},
		{"wrong finite group key", otherKey[:], signature, fixture.Round, "OP_CHECKSIGFROMSTACK"},
		{"round zero", key, signature, 0, "OP_VERIFY"},
		{"group key at infinity", make([]byte, len(key)), signature, fixture.Round, "OP_CHECKSIGFROMSTACK"},
		{"signature at infinity", key, infinity, fixture.Round, "OP_CHECKSIGFROMSTACK"},
		{"missing compression flag", key, uncompressed, fixture.Round, "OP_CHECKSIGFROMSTACK"},
		{"coordinate outside the field", key, outOfField, fixture.Round, "OP_CHECKSIGFROMSTACK"},
		{"opposite signature point", key, negated, fixture.Round, "OP_CHECKSIGFROMSTACK"},
		{"legacy signature length", key, make([]byte, 64), fixture.Round, "OP_NUMEQUALVERIFY"},
	}
	const dst = "BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_"
	for _, round := range []int64{1, 2, 3, 5, 1<<32 + 1, 1<<62 - 1} {
		var encoded [8]byte
		binary.BigEndian.PutUint64(encoded[:], uint64(round))
		message := sha256.Sum256(encoded[:])
		// With group secret 1, the public key is G2 and the signature equals hash-to-G1.
		point, err := bls12381.HashToG1(message[:], []byte(dst))
		if err != nil {
			t.Fatal(err)
		}
		compressed := point.Bytes()
		tests = append(tests, testCase{fmt.Sprintf("reference round %d", round), otherKey[:], compressed[:], round, ""})
	}
	for _, row := range tests {
		t.Run(row.name, func(t *testing.T) {
			instance := vmtest.Instantiate(t, contract, []string{"reveal"}, map[string][]byte{"pk": row.key}, server, emulator)
			if row.name == "recorded Quicknet round" {
				t.Logf("instantiated verifier: %d bytes", len(instance.Scripts["reveal"]))
			}
			witness := wire.TxWitness{row.sig, vmtest.ScriptInt(t, row.round)}
			ptx := vmtest.Tx{
				Inputs:  []vmtest.Input{{Instance: instance, Function: "reveal", Value: 1000, Witness: witness}},
				Outputs: []vmtest.Output{{Script: instance.PkScript, Value: 1000}},
			}.Build(t)
			vmtest.Require(t, vmtest.ExecuteAll(ptx, emulator), row.wantError)
		})
	}
}
