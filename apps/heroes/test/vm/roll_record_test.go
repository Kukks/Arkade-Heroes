package vm

import (
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
)

// renewal is a register proof renewing serial from a coin whose creating transaction holds sheets, states and rolls.
func (w *world) renewal(t *testing.T, serial, value int64, sheets, states, rolls [][]byte, slot int) heroCase {
	return heroCase{
		fn: "renew", serial: serial, tree: serial, inputValue: value, assets: w.heroCoin(serial),
		sheets: sheets, states: states, rolls: rolls,
		witness: map[string][]byte{"sig": {}}, signer: w.owner.priv,
		clock: now, expiry: now + 3600, proof: true, message: register,
		outs:      []vmtest.Output{w.heroOutput(t, serial, value)},
		outSheets: [][]byte{sheets[slot]}, outStates: [][]byte{states[slot]}, outRolls: rolls,
	}
}

func TestRenewKeepsRoll(t *testing.T) {
	w := load(t)
	f, j := w.breedingCase(t, "stud")
	egg := num(t, f.Lane.Egg)
	sheets, states, roll := hexes(t, j.Sheets), hexes(t, j.States), unhex(t, j.Roll)
	w.runHero(t, func() heroCase { return w.renewal(t, egg, carrier, sheets, states, [][]byte{roll}, 2) }, []heroRow{
		{"RK1", "a bred egg renewed from its breeding, its roll kept", nil, "", nil},
		{"RK2", "the same with no packet 74", func(c *heroCase) { c.outRolls = nil }, "roll kept", nil},
		{"RK3", "the same with the roll's kin byte flipped", func(c *heroCase) { c.outRolls = [][]byte{flip(roll, 9)} }, "roll kept", nil},
	})
	w.runHero(t, func() heroCase {
		c := w.renewal(t, num(t, j.Dam.Serial), heroValue-j.Fee-j.StudFee-carrier, sheets, states, [][]byte{roll}, 0)
		c.outRolls = nil
		return c
	}, []heroRow{{"RK4", "the dam renewed from the breeding, no packet 74", nil, "", nil}})

	s := loadWilds(t)
	for _, h := range []struct {
		id   string
		hunt wildsHunt
	}{{"RK5", s.f.Won}, {"RK6", s.f.Lost}} {
		outcome := unhex(t, h.hunt.Outcome)
		w.runHero(t, func() heroCase {
			return w.renewal(t, s.serial, heroValue, [][]byte{unhex(t, s.f.Sheet)}, [][]byte{unhex(t, h.hunt.Cleared)}, [][]byte{outcome}, 0)
		}, []heroRow{
			{h.id, "a hero renewed after a hunt, its outcome record kept", nil, "", nil},
			{h.id + "b", "the same with no packet 74", func(c *heroCase) { c.outRolls = nil }, "roll kept", nil},
		})
	}
	hatched := num(t, w.f.Hero.Serial)
	w.runHero(t, func() heroCase {
		c := w.renewal(t, hatched, heroValue, [][]byte{unhex(t, w.f.Hatch.Next.Sheet)}, [][]byte{unhex(t, w.f.Hatch.Next.State)}, nil, 0)
		c.outRolls = [][]byte{unhex(t, s.f.Won.Outcome)}
		return c
	}, []heroRow{{"RK7", "a hatched hero's renewal adds a hunt outcome under its serial", nil, "roll kept", nil}})
}

func TestHatchBredAfterRenewal(t *testing.T) {
	w := load(t)
	_, j := w.breedingCase(t, "stud")
	w.runHero(t, func() heroCase {
		c := w.bredEgg(t, "stud")
		c.sheets, c.states, c.witness["slot"] = hexes(t, j.Sheets)[2:], hexes(t, j.States)[2:], vmtest.ScriptInt(t, 0)
		return c
	}, []heroRow{{"RK8", "hatchBred from a renewal's records: the egg's alone and its kept roll", nil, "", nil}})
}

func TestBreedLastSeq(t *testing.T) {
	w := load(t)
	f, _ := w.breedingCase(t, "stud")
	last := base + num(t, f.Lane.LaneID)*base + num(t, f.Lane.SeqSupply) - 1
	gen0 := num(t, f.Lane.Gen0Now)
	w.runBreeding(t, func() breedCase { return w.breeding(t, "stud") }, []breedRow{
		{"RK9", "the lane's last SEQ unit burned, the lane's output holding no SEQ", func(c *breedCase) {
			c.egg = last
			c.in[2].Assets = w.assets(w.ctrl, int64(1), w.seq, int64(1), w.gen0, gen0)
			c.outs[3].Assets = w.assets(w.ctrl, int64(1), w.gen0, gen0)
			c.outs[2] = w.heroOutput(t, last, carrier)
			c.witness[0]["c"] = vmtest.ScriptInt(t, last)
			c.witness[2]["qPar"] = []byte{w.heroTree(t, last).Parity()}
			c.sheets[2] = patch(c.sheets[2], 0, le(last, 8)...)
			c.states[2] = patch(c.states[2], 0, le(last, 8)...)
			c.rolls[0] = patch(c.rolls[0], 0, le(last, 8)...)
		}, "", "", ""},
	})
}
