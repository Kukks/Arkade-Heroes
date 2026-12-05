package beacon_test

import (
	"encoding/hex"
	"encoding/json"
	"math/big"
	"os"
	"reflect"
	"slices"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/btcsuite/btcd/wire/v2"
)

type vector struct {
	PublicKey, Signature   string
	Genesis, Period, Round int64
}

func readVector(t *testing.T) vector {
	data, err := os.ReadFile("vectors/evmnet.json")
	if err != nil {
		t.Fatal(err)
	}
	var v vector
	if err := json.Unmarshal(data, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestRevealWitnessOrder(t *testing.T) {
	v := readVector(t)
	key, err := hex.DecodeString(v.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	sig, err := hex.DecodeString(v.Signature)
	if err != nil {
		t.Fatal(err)
	}
	values := map[string][]byte{"genesis": vmtest.ScriptInt(t, v.Genesis), "period": vmtest.ScriptInt(t, v.Period)}
	for i, field := range []string{"xC1", "xC0", "yC1", "yC0"} {
		values["pk."+field] = vmtest.ScriptBigInt(t, new(big.Int).SetBytes(key[32*i:32*(i+1)]))
	}
	server, emulator := vmtest.FixedPublicKey(1), vmtest.FixedPrivateKey(2)
	contract := vmtest.Compile(t, "contracts/example.ark")
	instance := vmtest.Instantiate(t, contract, []string{"reveal"}, values, server, emulator.PubKey())
	round := vmtest.ScriptInt(t, v.Round)
	if abi := contract.Witness(t, "reveal", map[string][]byte{"round": round, "sig": sig}); !reflect.DeepEqual(abi, wire.TxWitness{sig, round}) {
		t.Fatalf("reveal's witness is %x, want signature then round", abi)
	}
	trailingZero, eightBytes := append(slices.Clone(round), 0), make([]byte, 8)
	copy(eightBytes, round)
	for _, row := range []struct {
		name    string
		witness wire.TxWitness
		wantErr string
	}{
		{"signature then round, as encodeWitness writes it", wire.TxWitness{sig, round}, ""},
		{"round then signature", wire.TxWitness{round, sig}, "OP_NUMEQUALVERIFY failed"},
		{"round 2^63 does not fit the eight bytes the script hashes", wire.TxWitness{sig, vmtest.ScriptBigInt(t, new(big.Int).Lsh(big.NewInt(1), 63))}, "OP_NUM2BIN"},
		{"round with a trailing zero byte", wire.TxWitness{sig, trailingZero}, "is not minimally encoded"},
		{"round zero-padded to eight bytes", wire.TxWitness{sig, eightBytes}, "is not minimally encoded"},
	} {
		t.Run(row.name, func(t *testing.T) {
			ptx := vmtest.Tx{
				Inputs:  []vmtest.Input{{Instance: instance, Function: "reveal", Value: 1000, Witness: row.witness}},
				Outputs: []vmtest.Output{{Script: instance.PkScript, Value: 1000}},
			}.Build(t)
			vmtest.Require(t, vmtest.ExecuteAll(ptx, emulator.PubKey()), row.wantErr)
		})
	}
}

func TestRequireFuture(t *testing.T) {
	v := readVector(t)
	server, emulator := vmtest.FixedPublicKey(1), vmtest.FixedPrivateKey(2)
	values := map[string][]byte{"genesis": vmtest.ScriptInt(t, v.Genesis), "period": vmtest.ScriptInt(t, v.Period)}
	instance := vmtest.Instantiate(t, vmtest.Compile(t, "contracts/example.ark"), []string{"commit"}, values, server, emulator.PubKey())
	at := v.Genesis + (v.Round-1)*v.Period
	// The debug map places inlined library code at its call, so each refusal is pinned to its require by how it
	// fails: `round >= 1` at commit's only OP_VERIFY, the elapsed check as the false it leaves at the end.
	const call, elapsed, round = "Drand.requireFuture(", "false stack entry at end of script", "opcode=OP_VERIFY"
	for _, row := range []struct {
		name         string
		round, clock int64
		want, vmText string
	}{
		{"accepted one second before the round's time", v.Round, at - 1, "", ""},
		{`refused at the round's time by "round elapsed"`, v.Round, at, call, elapsed},
		{`refused after the round's time by "round elapsed"`, v.Round, at + 1, call, elapsed},
		{`refused for round 0 by "round", while round 0's time is still ahead`, 0, v.Genesis - v.Period - 1, call, round},
	} {
		t.Run(row.name, func(t *testing.T) {
			ptx := vmtest.Tx{
				Inputs:  []vmtest.Input{{Instance: instance, Function: "commit", Value: 1000, Witness: wire.TxWitness{vmtest.ScriptInt(t, row.round)}}},
				Outputs: []vmtest.Output{{Script: instance.PkScript, Value: 1000}},
			}.Build(t)
			vmtest.RequireAt(t, vmtest.ExecuteAll(ptx, emulator.PubKey(), vmtest.WithClock(row.clock)), instance, "commit", row.want, row.vmText)
		})
	}
}
