package vm

import (
	"bufio"
	"encoding/json"
	"fmt"
	"maps"
	"math/big"
	"os"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/extension"
	"github.com/btcsuite/btcd/btcec/v2"
)

type fuzzCall struct {
	Fn, Packet, Want string
	Args             map[string]string
}

type fuzzCase struct {
	ID, Contract string
	Calls        []fuzzCall
}

type fuzzTarget struct {
	contract *vmtest.Artifact
	instance *vmtest.Instance
	packet   uint8
}

// TestFuzz replays the case file HEROES_FUZZ names, as fuzz.ts writes it, and writes every
// call whose VM outcome differs from the engines' to HEROES_FUZZ_OUT.
func TestFuzz(t *testing.T) {
	path := os.Getenv("HEROES_FUZZ")
	if path == "" {
		t.Skip("HEROES_FUZZ names no case file")
	}
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	var cases []fuzzCase
	scanner := bufio.NewScanner(file)
	scanner.Buffer(nil, 1<<24)
	for scanner.Scan() {
		var c fuzzCase
		if err := json.Unmarshal(scanner.Bytes(), &c); err != nil {
			t.Fatal(err)
		}
		cases = append(cases, c)
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}

	emulator := vmtest.FixedPublicKey(2)
	targets := map[string]fuzzTarget{}
	for name, packet := range map[string]uint8{"fight": 75, "genetics": 72} {
		contract := vmtest.Compile(t, "testdata/"+name+".ark")
		instance := vmtest.Tree(t, contract, nil, vmtest.FixedPublicKey(1), emulator)
		targets[name] = fuzzTarget{contract, instance, packet}
		for function, script := range instance.Scripts {
			t.Logf("%s.%s script: %d bytes", name, function, len(script))
		}
	}

	var mu sync.Mutex
	var wrong []string
	calls, disagree := map[string]int{}, map[string]int{}
	shards := runtime.NumCPU()
	t.Run("shards", func(t *testing.T) {
		for shard := range shards {
			t.Run(fmt.Sprint(shard), func(t *testing.T) {
				t.Parallel()
				for i := shard; i < len(cases); i += shards {
					target, ok := targets[cases[i].Contract]
					if !ok {
						t.Fatalf("%s: unknown contract %q", cases[i].ID, cases[i].Contract)
					}
					for _, call := range cases[i].Calls {
						got := fuzzRun(t, target, emulator, call)
						key := cases[i].Contract + "." + call.Fn
						mu.Lock()
						calls[key]++
						if got != call.Want {
							disagree[key]++
							line, _ := json.Marshal(map[string]string{"id": cases[i].ID, "fn": call.Fn, "want": call.Want, "got": got})
							wrong = append(wrong, string(line))
						}
						mu.Unlock()
					}
				}
			})
		}
	})

	slices.Sort(wrong)
	if out := os.Getenv("HEROES_FUZZ_OUT"); out != "" {
		if err := os.WriteFile(out, []byte(strings.Join(wrong, "\n")+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	total := 0
	for _, key := range slices.Sorted(maps.Keys(calls)) {
		total += calls[key]
		t.Logf("%-22s %7d calls %7d disagree", key, calls[key], disagree[key])
	}
	t.Logf("%d cases, %d calls, %d disagree", len(cases), total, len(wrong))
	if len(wrong) > 0 {
		t.Errorf("%d of %d calls disagree with the engines, first: %s", len(wrong), total, wrong[0])
	}
}

// fuzzRun returns "" when the VM accepts the call, else the refusing require's message.
func fuzzRun(t *testing.T, target fuzzTarget, emulator *btcec.PublicKey, call fuzzCall) string {
	values := map[string][]byte{}
	for _, input := range target.contract.Function(t, call.Fn).Arkade.Inputs {
		text, ok := call.Args[input.Name]
		if !ok {
			t.Fatalf("%s: no %s", call.Fn, input.Name)
		}
		if input.Type == "int" || input.Type == "bool" {
			number, ok := new(big.Int).SetString(text, 10)
			if !ok {
				t.Fatalf("%s: %s is not a decimal: %q", call.Fn, input.Name, text)
			}
			values[input.Name] = vmtest.ScriptBigInt(t, number)
		} else {
			values[input.Name] = unhex(t, text)
		}
	}
	tx := vmtest.Tx{
		Inputs: []vmtest.Input{{
			Instance: target.instance, Function: call.Fn, Value: 1000,
			Witness: target.contract.Witness(t, call.Fn, values),
		}},
		Outputs: []vmtest.Output{{Script: target.instance.PkScript, Value: 1000}},
		Packets: []extension.Packet{extension.UnknownPacket{PacketType: target.packet, Data: unhex(t, call.Packet)}},
	}.Build(t)
	err := vmtest.ExecuteAll(tx, emulator)
	if err == nil {
		return ""
	}
	site, locateErr := vmtest.Locate(err, target.instance, call.Fn)
	switch {
	case locateErr != nil:
		return locateErr.Error()
	case site.Message != "":
		return site.Message
	default:
		return site.String()
	}
}
