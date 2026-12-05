package signedactions_test

import (
	"encoding/hex"
	"encoding/json"
	"maps"
	"os"
	"slices"
	"strconv"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
)

func TestAuthMatchesTypeScript(t *testing.T) {
	data, err := os.ReadFile("vectors/auth.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		WorldID      string `json:"worldId"`
		Action, Card map[string]string
	}
	if err := json.Unmarshal(data, &v); err != nil {
		t.Fatal(err)
	}
	unhex := func(s string) []byte {
		b, err := hex.DecodeString(s)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	action := map[string][]byte{"want": unhex(v.Action["digest"]), "worldId": unhex(v.WorldID), "key": unhex(v.Action["key"])}
	for _, name := range []string{"code", "serial", "seq", "amount", "energy", "notAfter"} {
		n, err := strconv.ParseInt(v.Action[name], 10, 64)
		if err != nil {
			t.Fatal(err)
		}
		action[name] = vmtest.ScriptInt(t, n)
	}
	card := map[string][]byte{"want": unhex(v.Card["digest"]), "worldId": unhex(v.WorldID), "program": unhex(v.Card["program"])}

	server, emulator := vmtest.FixedPublicKey(1), vmtest.FixedPrivateKey(2)
	contract := vmtest.Compile(t, "testdata/digests.ark")
	instance := vmtest.Instantiate(t, contract, []string{"action", "card"}, nil, server, emulator.PubKey())
	run := func(function string, values map[string][]byte) error {
		ptx := vmtest.Tx{
			Inputs:  []vmtest.Input{{Instance: instance, Function: function, Value: 1000, Witness: contract.Witness(t, function, values)}},
			Outputs: []vmtest.Output{{Script: instance.PkScript, Value: 1000}},
		}.Build(t)
		return vmtest.ExecuteAll(ptx, emulator.PubKey())
	}
	for _, kind := range []struct {
		function, require string
		values            map[string][]byte
	}{
		{"action", "action digest", action},
		{"card", "card digest", card},
	} {
		t.Run(kind.function+" digest equals the TypeScript one", func(t *testing.T) {
			vmtest.RequireAt(t, run(kind.function, kind.values), instance, kind.function, "")
		})
		for _, name := range slices.Sorted(maps.Keys(kind.values)) {
			if name == "want" {
				continue
			}
			t.Run(kind.function+" with "+name+" changed by one", func(t *testing.T) {
				changed := maps.Clone(kind.values)
				changed[name] = slices.Clone(changed[name])
				changed[name][0] ^= 1
				vmtest.RequireAt(t, run(kind.function, changed), instance, kind.function, kind.require)
			})
		}
	}
}
