package vm

import (
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
)

// bredEgg hatches the egg of a fixture breeding from that breeding's own packets: its records at slot 2, its roll alone.
func (w *world) bredEgg(t *testing.T, name string) heroCase {
	f, j := w.breedingCase(t, name)
	egg := num(t, f.Lane.Egg)
	return heroCase{
		fn: "hatchBred", serial: egg, tree: egg, inputValue: carrier, assets: w.heroCoin(egg),
		sheets: hexes(t, j.Sheets), states: hexes(t, j.States), rolls: [][]byte{unhex(t, j.Roll)},
		witness:   map[string][]byte{"slot": vmtest.ScriptInt(t, 2), "sig": unhex(t, w.f.Beacon.Signature)},
		clock:     now,
		outs:      []vmtest.Output{w.heroOutput(t, egg, carrier)},
		outSheets: [][]byte{unhex(t, j.Hatch.Sheet)}, outStates: [][]byte{unhex(t, j.Hatch.State)},
	}
}

func TestHatchBred(t *testing.T) {
	w := load(t)
	f, _ := w.breedingCase(t, "stud")
	for _, j := range f.Cases {
		w.runHero(t, func() heroCase { return w.bredEgg(t, j.Name) }, []heroRow{
			{"HB0", "the egg of " + j.Name + " hatches into mix's child", nil, "", nil},
		})
	}

	egg := num(t, f.Lane.Egg)
	beaconSig := unhex(t, w.f.Beacon.Signature)
	inState := func(offset int, value ...byte) func(*heroCase) {
		return func(c *heroCase) { c.states[2] = patch(c.states[2], offset, value...) }
	}
	outState := func(offset int, value ...byte) func(*heroCase) {
		return func(c *heroCase) { c.outStates[0] = patch(c.outStates[0], offset, value...) }
	}
	w.runHero(t, func() heroCase { return w.bredEgg(t, "stud") }, []heroRow{
		{"HB1", "a first-generation egg", func(c *heroCase) {
			c.sheets, c.states, c.rolls = [][]byte{eggSheet(egg, w.owner.pub, w.owner.program)}, [][]byte{eggState(egg, w.f.Beacon.Round)}, nil
			c.witness["slot"] = vmtest.ScriptInt(t, 0)
		}, "bred", nil},
		{"HB2", "a hatched hero", inState(31, 0), "an egg", nil},
		{"HB3", "in a session", inState(31, 2), "an egg", nil},
		{"HB4", "egg pinned to another round than the signature's", inState(32, le(w.f.Beacon.Round+1, 8)...), "Drand.verifyKey(", nil},
		{"HB5", "one signature byte flipped", func(c *heroCase) { c.witness["sig"] = patch(beaconSig, 40, beaconSig[40]^1) }, "Drand.verifyKey(", nil},
		{"HB6", "no roll record", func(c *heroCase) { c.rolls = nil }, "a roll record", nil},
		{"HB7", "the roll record at stage 1", func(c *heroCase) { c.rolls[0] = patch(c.rolls[0], 8, 1) }, "roll at stage 0", nil},
		{"HB8", "the roll record names another serial", func(c *heroCase) { c.rolls[0] = flip(c.rolls[0], 0) }, "a record with my serial", nil},
		{"HB9", "two roll records with its serial", func(c *heroCase) { c.rolls = append(c.rolls, c.rolls[0]) }, "at most one record with my serial", nil},
		{"HB10", "a roll packet one byte short", func(c *heroCase) { c.rolls[0] = c.rolls[0][:95] }, "whole records, at most four", nil},
		{"HB11", "genome one byte off from mix", func(c *heroCase) { c.outSheets[0] = flip(c.outSheets[0], 72) }, "sheet", nil},
		{"HB12", "sheet's dam changed", func(c *heroCase) { c.outSheets[0] = flip(c.outSheets[0], 112) }, "sheet", nil},
		{"HB13a", "breedsLeft one more", func(c *heroCase) { c.outStates[0] = patch(c.outStates[0], 20, c.outStates[0][20]+1) }, "state", nil},
		{"HB13b", "breedsLeft one less", func(c *heroCase) { c.outStates[0] = patch(c.outStates[0], 20, c.outStates[0][20]-1) }, "state", nil},
		{"HB14", "xp changed", func(c *heroCase) { c.outStates[0] = flip(c.outStates[0], 8) }, "state", nil},
		{"HB15", "birth round changed", outState(32, le(w.f.Beacon.Round+1, 8)...), "state", nil},
		{"HB16", "still an egg", outState(31, 1), "state", nil},
		{"HB17", "a roll record left in the output", func(c *heroCase) { c.outRolls = c.rolls }, "no roll", nil},
		{"HB18", "two inputs", func(c *heroCase) { c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}} }, "one input", nil},
		{"HB19", "inside a register proof", func(c *heroCase) { c.proof, c.message = true, register }, "one input", nil},
		{"HB20", "register message on an ordinary transaction", func(c *heroCase) { c.message = register }, "not in a proof", nil},
		{"HB21", "value changed", func(c *heroCase) { c.outs[0].Value-- }, "hero continues", []string{"source value"}},
		{"HB22", "an asset issued beside", func(c *heroCase) {
			c.outs = append(c.outs, vmtest.Output{Script: otherScript})
			c.groups = asset.Packet{issue(1, 5)}
		}, "nothing made or destroyed", nil},
		{"HB23", "seventeen asset groups", func(c *heroCase) {
			c.assets = w.heroCoin(egg, w.bags(16)...)
			c.outs[0].Assets = c.assets
		}, "at most 16 asset groups", nil},
		{"HB24", "slot past the records", func(c *heroCase) { c.witness["slot"] = vmtest.ScriptInt(t, 3) }, "slot in range", nil},
		{"HB25", "slot names the sire's records", func(c *heroCase) { c.witness["slot"] = vmtest.ScriptInt(t, 1) }, "slot holds my record", nil},
		{"HB26", "coin holds 1 HERO", func(c *heroCase) { c.assets, c.outs[0].Assets = w.heroCoin(1), w.heroCoin(1) }, "a hero", nil},
		{"HB22b", "fifteen groups kept, the sixteenth a fresh issuance", func(c *heroCase) {
			c.assets = w.heroCoin(egg, w.bags(14)...)
			c.outs[0].Assets = c.assets
			c.outs = append(c.outs, vmtest.Output{Script: otherScript})
			c.groups = asset.Packet{issue(1, 5)}
		}, "nothing made or destroyed", nil},
		{"HB24b", "slot holds its state but is past the sheets", func(c *heroCase) {
			c.states = append(c.states, c.states[2])
			c.witness["slot"] = vmtest.ScriptInt(t, 3)
		}, "slot in range", nil},
		{"HB25b", "slot holds its state and the sire's sheet", func(c *heroCase) { c.sheets[2] = c.sheets[1] }, "slot holds my record", nil},
	})

	// Swapping the roll's genomes or flipping its kin byte changes the engine's child for some fixture case;
	// on that case the script must refuse the original child.
	changes := []struct {
		id, name string
		alt      func(breedingCaseJSON) string
		mutate   func([]byte) []byte
	}{
		{"HB27", "the roll's genomes swapped", func(j breedingCaseJSON) string { return j.Swapped }, func(r []byte) []byte {
			return cat(r[:10], r[42:74], r[10:42], r[74:])
		}},
		{"HB28", "the roll's kin byte flipped", func(j breedingCaseJSON) string { return j.Unkin }, func(r []byte) []byte { return flip(r, 9) }},
	}
	for _, change := range changes {
		for _, j := range f.Cases {
			if change.alt(j) == j.Hatch.Sheet[144:208] {
				continue
			}
			w.runHero(t, func() heroCase { return w.bredEgg(t, j.Name) }, []heroRow{
				{change.id, j.Name + ": " + change.name, func(c *heroCase) { c.rolls[0] = change.mutate(c.rolls[0]) }, "sheet", nil},
			})
			break
		}
	}
}

func TestHatchRefusesBredEgg(t *testing.T) {
	w := load(t)
	w.runHero(t, func() heroCase {
		c := w.bredEgg(t, "stud")
		c.fn = "hatch"
		return c
	}, []heroRow{{"HB29", "hatch, the first-generation path, on a bred egg", nil, "first generation", nil}})
}
