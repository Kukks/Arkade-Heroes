package vm

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/extension"
)

type fightStep struct {
	From            int64
	State, Expected string
	Over            bool
	Winner          byte
}

type fightRow struct {
	ID                        int
	Name, Seed, Genome        string
	XP, Level, Element, Depth int64
	HeroBlock, MonsterBlock   string
	A, B, Matchup             string
	Wild                      bool
	One                       []fightStep
	Six                       fightStep
}

type fightRefusal struct {
	Name, Fn, Seed, A, B, State, Packet string
	From                                int64
}

func TestFight(t *testing.T) {
	raw, err := os.ReadFile("testdata/fight.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Coverage map[string]int
		Fights   []fightRow
		Refusals []fightRefusal
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.Fights) == 0 || len(fixture.Coverage) == 0 || len(fixture.Refusals) == 0 {
		t.Fatal("empty fight fixture")
	}
	for name, count := range fixture.Coverage {
		if count < 3 {
			t.Errorf("%s reached %d times, want at least 3", name, count)
		}
	}

	contract := vmtest.Compile(t, "testdata/fight.ark")
	emu := vmtest.FixedPrivateKey(2).PubKey()
	server := vmtest.FixedPrivateKey(1).PubKey()
	functions := []string{"derive", "one", "six", "level", "odds", "gear"}
	instance := vmtest.Instantiate(t, contract, functions, nil, server, emu)
	for _, name := range functions {
		t.Logf("%s script: %d bytes", name, len(instance.Scripts[name]))
	}

	run := func(t *testing.T, name string, args map[string][]byte, packet []byte, want string) {
		t.Helper()
		ptx := vmtest.Tx{
			Inputs: []vmtest.Input{{
				Instance: instance, Function: name, Value: 1000,
				Witness: contract.Witness(t, name, args),
			}},
			Outputs: []vmtest.Output{{Script: otherScript, Value: 1000}},
			Packets: []extension.Packet{extension.UnknownPacket{PacketType: 75, Data: packet}},
		}.Build(t)
		vmtest.RequireAt(t, vmtest.ExecuteAll(ptx, emu), instance, name, want)
	}

	step := func(t *testing.T, row fightRow, name string, s fightStep, want string) {
		t.Helper()
		packet := append(unhex(t, s.Expected), 0, s.Winner)
		if s.Over {
			packet[10] = 1
		}
		switch want {
		case "fight state":
			packet[0] ^= 1
		case "fight decision":
			packet[11] ^= 1
		}
		run(t, name, map[string][]byte{
			"seed": unhex(t, row.Seed), "from": vmtest.ScriptInt(t, s.From),
			"a": unhex(t, row.A), "b": unhex(t, row.B),
			"state": unhex(t, s.State),
		}, packet, want)
	}

	played := 0
	for _, row := range fixture.Fights {
		t.Run(strings.TrimSuffix(fmt.Sprintf("fight-%03d-%s", row.ID, row.Name), "-"), func(t *testing.T) {
			if row.HeroBlock != row.A || (row.Wild && row.MonsterBlock != row.B) {
				t.Fatal("fight inputs differ from their derived blocks")
			}
			t.Run("derive", func(t *testing.T) {
				run(t, "derive", map[string][]byte{
					"genome": unhex(t, row.Genome), "xp": vmtest.ScriptInt(t, row.XP),
					"seed": unhex(t, row.Seed), "element": vmtest.ScriptInt(t, row.Element),
					"depth": vmtest.ScriptInt(t, row.Depth),
				}, cat(unhex(t, row.HeroBlock), unhex(t, row.MonsterBlock)), "")
			})
			t.Run("level", func(t *testing.T) {
				run(t, "level", map[string][]byte{"xp": vmtest.ScriptInt(t, row.XP)}, le(row.Level, 1), "")
			})
			t.Run("matchup", func(t *testing.T) {
				run(t, "odds", map[string][]byte{"a": unhex(t, row.A), "b": unhex(t, row.B)}, unhex(t, row.Matchup), "")
			})
			for _, s := range row.One {
				t.Run(fmt.Sprintf("one-%d", s.From), func(t *testing.T) { step(t, row, "one", s, "") })
			}
			t.Run("six", func(t *testing.T) { step(t, row, "six", row.Six, "") })
			played += len(row.One)
		})
	}
	if played == 0 || len(fixture.Fights[0].One) == 0 {
		t.Fatal("no one-round checkpoints in fight fixture")
	}
	raw, err = os.ReadFile("../../src/engine/gear-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors []struct {
		Block, Equipped string
		Kind            int64
	}
	if err := json.Unmarshal(raw, &vectors); err != nil || len(vectors) != 91 {
		t.Fatalf("gear vectors: %d, %v", len(vectors), err)
	}
	raised := 0
	for i, v := range vectors {
		t.Run(fmt.Sprintf("gear-%02d-kind-%d", i, v.Kind), func(t *testing.T) {
			run(t, "gear", map[string][]byte{"block": unhex(t, v.Block), "kind": vmtest.ScriptInt(t, v.Kind)}, unhex(t, v.Equipped), "")
		})
		if v.Block != v.Equipped {
			raised = i
		}
	}
	t.Run("gear-unequipped-block", func(t *testing.T) {
		v := vectors[raised]
		run(t, "gear", map[string][]byte{"block": unhex(t, v.Block), "kind": vmtest.ScriptInt(t, v.Kind)}, unhex(t, v.Block), "equipped")
	})

	first := fixture.Fights[0]
	t.Run("wrong-state-byte", func(t *testing.T) { step(t, first, "one", first.One[0], "fight state") })
	t.Run("flipped-winner", func(t *testing.T) { step(t, first, "six", first.Six, "fight decision") })
	// A library require is located at the test contract's call, not at its own message.
	inside := map[string]string{"one": "expect(a, b, Fight.round(", "six": "state = Fight.roundWithMatchup("}
	for _, r := range fixture.Refusals {
		t.Run("refuse-"+r.Name, func(t *testing.T) {
			run(t, r.Fn, map[string][]byte{
				"seed": unhex(t, r.Seed), "from": vmtest.ScriptInt(t, r.From),
				"a": unhex(t, r.A), "b": unhex(t, r.B), "state": unhex(t, r.State),
			}, unhex(t, r.Packet), inside[r.Fn])
		})
	}
}
