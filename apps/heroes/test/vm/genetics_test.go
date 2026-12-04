package vm

import (
	"encoding/json"
	"math/big"
	"os"
	"strconv"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/extension"
)

type geneticsPedigree struct {
	Serial, Sire, Dam string
}

type geneticsFixture struct {
	Children []struct {
		Name, Seed, Sire, Dam, Child      string
		Generation, Kin, Breeds, Cooldown int64
	}
	Kinships []struct {
		Name                                      string
		A, B                                      geneticsPedigree
		AGeneration, BGeneration, Kin, Generation int64
	}
	Absorptions []struct {
		Name, Seed, Survivor, Dead, Absorbed string
		Chance                               int64
		Bounded                              bool
	}
	Bounds []struct {
		Name, Before, After, Dead string
		Bounded                   bool
	}
}

func geneticsSerial(t *testing.T, decimal string) []byte {
	t.Helper()
	value, err := strconv.ParseUint(decimal, 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	return vmtest.ScriptBigInt(t, new(big.Int).SetUint64(value))
}

func TestGenetics(t *testing.T) {
	raw, err := os.ReadFile("testdata/genetics.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases geneticsFixture
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases.Children) == 0 || len(cases.Kinships) == 0 || len(cases.Absorptions) == 0 || len(cases.Bounds) == 0 {
		t.Fatal("genetics fixture is missing cases")
	}

	contract := vmtest.Compile(t, "testdata/genetics.ark")
	emulator := vmtest.FixedPublicKey(2)
	instance := vmtest.Tree(t, contract, nil, vmtest.FixedPublicKey(1), emulator)
	run := func(t *testing.T, function string, witness map[string][]byte, packet []byte, refusal string) {
		t.Helper()
		tx := vmtest.Tx{
			Inputs: []vmtest.Input{{
				Instance: instance, Function: function, Witness: contract.Witness(t, function, witness), Value: 1000,
			}},
			Outputs: []vmtest.Output{{Script: instance.PkScript, Value: 1000}},
			Packets: []extension.Packet{extension.UnknownPacket{PacketType: 72, Data: packet}},
		}.Build(t)
		vmtest.RequireAt(t, vmtest.ExecuteAll(tx, emulator), instance, function, refusal)
	}

	for i, row := range cases.Children {
		t.Run("child/"+row.Name, func(t *testing.T) {
			witness := map[string][]byte{
				"seed": unhex(t, row.Seed), "sire": unhex(t, row.Sire), "dam": unhex(t, row.Dam),
				"generation": vmtest.ScriptInt(t, row.Generation), "kin": vmtest.ScriptInt(t, row.Kin),
			}
			packet := cat(unhex(t, row.Child), le(row.Breeds, 1), le(row.Cooldown, 4))
			run(t, "checkChild", witness, packet, "")
			if i == 0 {
				t.Run("wrong_genome", func(t *testing.T) {
					run(t, "checkChild", witness, patch(packet, 0, packet[0]^1), "child genome")
				})
				t.Run("wrong_breeds", func(t *testing.T) {
					run(t, "checkChild", witness, patch(packet, 32, packet[32]+1), "child breeds")
				})
			}
		})
	}
	for _, row := range cases.Kinships {
		t.Run("kinship/"+row.Name, func(t *testing.T) {
			run(t, "checkKinship", map[string][]byte{
				"aSerial": geneticsSerial(t, row.A.Serial), "aSire": geneticsSerial(t, row.A.Sire), "aDam": geneticsSerial(t, row.A.Dam),
				"bSerial": geneticsSerial(t, row.B.Serial), "bSire": geneticsSerial(t, row.B.Sire), "bDam": geneticsSerial(t, row.B.Dam),
				"aGeneration": vmtest.ScriptInt(t, row.AGeneration), "bGeneration": vmtest.ScriptInt(t, row.BGeneration),
			}, cat(le(row.Kin, 1), le(row.Generation, 2)), "")
		})
	}
	for i, row := range cases.Absorptions {
		t.Run("absorb/"+row.Name, func(t *testing.T) {
			witness := map[string][]byte{
				"seed": unhex(t, row.Seed), "survivor": unhex(t, row.Survivor), "dead": unhex(t, row.Dead), "chance": vmtest.ScriptInt(t, row.Chance),
			}
			bounded := byte(0)
			if row.Bounded {
				bounded = 1
			}
			packet := append(unhex(t, row.Absorbed), bounded)
			run(t, "checkAbsorb", witness, packet, "")
			if i == 0 {
				t.Run("wrong_genome", func(t *testing.T) {
					run(t, "checkAbsorb", witness, patch(packet, 1, packet[1]^1), "absorbed genome")
				})
			}
		})
	}
	for _, row := range cases.Bounds {
		t.Run("bound/"+row.Name, func(t *testing.T) {
			refusal := ""
			if !row.Bounded {
				refusal = "candidate bound"
			}
			run(t, "checkBound", map[string][]byte{
				"before": unhex(t, row.Before), "dead": unhex(t, row.Dead),
			}, unhex(t, row.After), refusal)
		})
	}
}
