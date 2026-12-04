package beacon_test

import (
	"encoding/hex"
	"encoding/json"
	"math/big"
	"os"
	"reflect"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/btcsuite/btcd/wire/v2"
)

func TestRevealWitnessOrder(t *testing.T) {
	data, err := os.ReadFile("vectors/evmnet.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		PublicKey, Signature   string
		Genesis, Period, Round int64
	}
	if err := json.Unmarshal(data, &v); err != nil {
		t.Fatal(err)
	}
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
	for _, row := range []struct {
		name    string
		witness wire.TxWitness
		wantErr string
	}{
		{"signature then round, as encodeWitness writes it", wire.TxWitness{sig, round}, ""},
		{"round then signature", wire.TxWitness{round, sig}, "OP_NUMEQUALVERIFY failed"},
		{"round 2^63 does not fit the eight bytes the script hashes", wire.TxWitness{sig, vmtest.ScriptBigInt(t, new(big.Int).Lsh(big.NewInt(1), 63))}, "OP_NUM2BIN"},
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
