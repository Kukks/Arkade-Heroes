package vm

import (
	"encoding/binary"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
)

func stepRoll(serial int64) []byte { return patch(roll(serial, 0), 8, 1) }

func extraGroups(c *heroCase, count int) {
	idx := uint16(len(c.outs))
	c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 0})
	for range count {
		c.groups = append(c.groups, issue(idx, 1))
	}
}

func TestHeroObey(t *testing.T) {
	w := load(t)
	f := w.f.Sessions
	a := num(t, w.f.Hero.Serial)
	b := num(t, f.Pair.Serial)
	sa, idleA := unhex(t, f.Idle.Sheet), unhex(t, f.Idle.State)
	sb, idleB := unhex(t, f.Pair.Idle.Sheet), unhex(t, f.Pair.Idle.State)
	deadline, floor := f.T+f.Terms.Length, heroValue-f.Terms.Stake
	rigged := vmtest.Compile(t, "../contracts/rigged.ark")
	module := vmtest.Tree(t, rigged, nil, w.server, w.emu.PubKey())
	program := module.PkScript[2:]
	solo := patch(unhex(t, f.Entry.State), 40, program...)
	pa := patch(unhex(t, f.Pair.OrderState), 40, program...)
	pb := patch(unhex(t, f.Pair.AcceptState), 40, program...)
	lead := vmtest.Input{Instance: module, Function: "step", Value: laneValue}
	leadingOut := vmtest.Output{Script: module.PkScript, Value: lead.Value}
	witness := func(partnerIndex int64) map[string][]byte {
		return map[string][]byte{
			"partnerIndex": vmtest.ScriptInt(t, partnerIndex),
			"slot":         vmtest.ScriptInt(t, 0),
			"partnerSlot":  vmtest.ScriptInt(t, 0),
		}
	}
	heroIn := func(serial, partnerIndex int64, sh, st []byte) vmtest.Input {
		return vmtest.Input{
			Instance: w.heroTree(t, serial), Function: "obey", Value: heroValue, Assets: w.heroCoin(serial),
			Packets: packets([][]byte{sh}, [][]byte{st}, nil),
			Witness: w.heroArt.Witness(t, "obey", witness(partnerIndex)),
		}
	}
	start := func() heroCase {
		return heroCase{
			fn: "obey", serial: a, tree: a, assets: w.heroCoin(a), clock: f.T,
			sheets: [][]byte{sa}, states: [][]byte{solo}, witness: witness(0),
			lead: []vmtest.Input{lead}, outs: []vmtest.Output{leadingOut, w.heroOutput(t, a, heroValue)},
			outSheets: [][]byte{sa}, outStates: [][]byte{solo},
		}
	}
	pair := func() heroCase {
		c := start()
		c.states, c.witness = [][]byte{pa}, witness(2)
		c.extra = []vmtest.Input{heroIn(b, 1, sb, pb)}
		c.outs = append(c.outs, w.heroOutput(t, b, heroValue))
		c.outSheets, c.outStates = [][]byte{sa, sb}, [][]byte{pa, pb}
		return c
	}
	withClear := func(c *heroCase) { c.outStates[0] = unhex(t, f.Entry.Cleared) }
	withRoll := func(c *heroCase) { c.outRolls = [][]byte{stepRoll(a)} }
	withValue := func(c *heroCase, sats int64) {
		c.outs[1].Value = sats
		c.outs[0].Value = laneValue + heroValue - sats
	}
	withPartnerState := func(c *heroCase, offset int, field []byte) {
		c.extra[0].Packets = packets([][]byte{sb}, [][]byte{patch(pb, offset, field...)}, nil)
	}
	changeSheet := func(c *heroCase) { c.outSheets[0] = patch(sa, 8, w.stranger.pub...) }
	changeXP := func(c *heroCase) {
		xp := binary.LittleEndian.Uint32(c.states[0][8:12])
		c.outStates[0] = patch(c.states[0], 8, le(int64(xp)+1, 4)...)
	}
	bag := vmtest.Asset{ID: w.bag, Amount: 10}
	w.runHero(t, start, []heroRow{
		{"S1", "solo step keeps state", nil, "", nil},
		{"S2", "solo step clears state and keeps round", withClear, "", nil},
		{"S3", "solo step writes stage one", withRoll, "", nil},
		{"S4", "deadline reached", func(c *heroCase) { c.clock = deadline }, "deadline not passed", nil},
		{"S5", "module program differs", func(c *heroCase) {
			c.lead[0] = vmtest.Input{Script: otherScript, Value: laneValue}
		}, "input 0 is the session module", nil},
		{"S6", "module program with witness version zero", func(c *heroCase) {
			c.lead[0] = vmtest.Input{Script: cat([]byte{0, 32}, program), Value: laneValue}
		}, "input 0 is the session module", nil},
		{"S7", "value one sat below the floor", func(c *heroCase) { withValue(c, floor-1) }, "value not below floor", nil},
		{"S8", "value at the floor", func(c *heroCase) { withValue(c, floor) }, "", nil},
		{"S9", "value one sat above the input", func(c *heroCase) { withValue(c, heroValue+1) }, "value not above input", nil},
		{"S10", "sheet names another owner", changeSheet, "sheet identical", nil},
		{"S11", "state awards more experience", changeXP, "state identical or cleared", nil},
		{"S12", "mode cleared with a session field left", func(c *heroCase) {
			withClear(c)
			c.outStates[0] = patch(c.outStates[0], 100, 1)
		}, "state identical or cleared", nil},
		{"S13", "entry stage in a step roll", func(c *heroCase) { c.outRolls = [][]byte{roll(a, 0)} }, "roll stage is not entry", nil},
		{"S14", "three inputs in a solo step", func(c *heroCase) {
			c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}}
		}, "solo: exactly two inputs", nil},
		{"S15", "inside a proof", func(c *heroCase) { c.proof, c.message = true, register }, "not in a proof", nil},
		{"S16", "hero at input zero", func(c *heroCase) {
			c.lead, c.extra = nil, c.lead
		}, "module is input 0", nil},
		{"S17", "hero is idle", func(c *heroCase) { c.states[0] = idleA }, "mode is in a session", nil},
		{"S18", "output rerouted", func(c *heroCase) { c.outs[1].Script = otherScript }, "hero continues", []string{"source script"}},
		{"S19", "bag asset given to module", func(c *heroCase) {
			c.assets = w.heroCoin(a, bag)
			c.outs[0].Assets = []vmtest.Asset{bag}
		}, "hero continues", []string{"source assets"}},
		{"S20", "made another asset", func(c *heroCase) { extraGroups(c, 1) }, "nothing made or destroyed", nil},
		{"S21", "seventeen asset groups", func(c *heroCase) { extraGroups(c, 16) }, "at most 16 asset groups", nil},
		{"S22", "only one HERO unit", func(c *heroCase) { c.assets = w.heroCoin(1) }, "a hero", nil},
		{"S23", "own slot past the sheets", func(c *heroCase) { c.sheets[0] = c.sheets[0][:121] }, "slot in range", nil},
		{"S24", "own sheet slot for another hero", func(c *heroCase) { c.sheets[0] = sb }, "slot holds my record", nil},
		{"S25", "own slot past the states", func(c *heroCase) { c.states[0] = c.states[0][:110] }, "slot in range", nil},
		{"S26", "own state slot for another hero", func(c *heroCase) { c.states[0] = idleB }, "slot holds my record", nil},
	})
	w.runHero(t, pair, []heroRow{
		{"S27", "own records at creating slot one", func(c *heroCase) {
			c.sheets, c.states = [][]byte{sb, sa}, [][]byte{pb, pa}
			c.witness["slot"] = vmtest.ScriptInt(t, 1)
		}, "", nil},
		{"S28", "partner records at creating slot one", func(c *heroCase) {
			c.extra[0].Packets = packets([][]byte{sa, sb}, [][]byte{pa, pb}, nil)
			c.witness["partnerSlot"] = vmtest.ScriptInt(t, 1)
		}, "", nil},
		{"S29", "pair step writes both rolls", func(c *heroCase) {
			c.outRolls = [][]byte{stepRoll(a), stepRoll(b)}
		}, "", nil},
		{"S30", "roll for one hero of two", withRoll, "packet holds exactly n records", nil},
		{"S31", "third sheet record", func(c *heroCase) { c.outSheets = append(c.outSheets, sa) }, "packet holds exactly n records", nil},
		{"S32", "third state record", func(c *heroCase) { c.outStates = append(c.outStates, pa) }, "packet holds exactly n records", nil},
		{"S33", "sheets at the other positions", func(c *heroCase) { c.outSheets = [][]byte{sb, sa} }, "sheet identical", nil},
		{"S34", "states at the other positions", func(c *heroCase) { c.outStates = [][]byte{pb, pa} }, "state identical or cleared", nil},
		{"S35", "rolls at the other positions", func(c *heroCase) {
			c.outRolls = [][]byte{stepRoll(b), stepRoll(a)}
		}, "roll at my position", nil},
		{"S36", "partner input holds a different serial", func(c *heroCase) {
			c.extra[0] = heroIn(b+1, 1, patch(sb, 0, le(b+1, 8)...), patch(pb, 0, le(b+1, 8)...))
		}, "partner holds partner serial", nil},
		{"S37", "partner input in a different session", func(c *heroCase) {
			withPartnerState(c, 80, le(f.Pair.Nonce+1, 4))
		}, "partner same session id", nil},
		{"S38", "partner input names another hero", func(c *heroCase) {
			withPartnerState(c, 84, le(b+1, 8))
		}, "partner names me", nil},
		{"S39", "pair step with only two inputs", func(c *heroCase) { c.extra = nil }, "pair: exactly three inputs", nil},
		{"S40", "partner is the active hero", func(c *heroCase) {
			c.states[0] = patch(pa, 84, le(a, 8)...)
		}, "partner is another hero", nil},
		{"S41", "partner index is the module", func(c *heroCase) {
			c.witness["partnerIndex"] = vmtest.ScriptInt(t, 0)
		}, "partner index distinct", nil},
		{"S42", "partner holds only one HERO unit", func(c *heroCase) {
			c.extra[0].Assets = w.heroCoin(1)
		}, "a hero", nil},
		{"S43", "partner slot past the sheets", func(c *heroCase) {
			c.extra[0].Packets = packets([][]byte{sb[:121]}, [][]byte{pb}, nil)
		}, "slot in range", nil},
		{"S44", "partner sheet slot for a different hero", func(c *heroCase) {
			c.extra[0].Packets = packets([][]byte{sa}, [][]byte{pb}, nil)
		}, "slot holds my record", nil},
		{"S45", "partner slot past the states", func(c *heroCase) {
			c.extra[0].Packets = packets([][]byte{sb}, [][]byte{pb[:110]}, nil)
		}, "slot in range", nil},
		{"S46", "partner state slot for a different hero", func(c *heroCase) {
			c.extra[0].Packets = packets([][]byte{sb}, [][]byte{pa}, nil)
		}, "slot holds my record", nil},
	})
	for _, row := range []struct {
		id, name string
		clear    bool
	}{{"S47", "both pair legs keep state", false}, {"S48", "both pair legs clear state", true}} {
		t.Run(row.name, func(t *testing.T) {
			c := pair()
			c.outRolls = [][]byte{stepRoll(a), stepRoll(b)}
			if row.clear {
				c.outStates = [][]byte{unhex(t, f.Pair.OrderCleared), unhex(t, f.Pair.AcceptCleared)}
			}
			ptx, vin := w.buildHero(t, c)
			w.check(t, row.id, ptx, c.clock, c.expiry, c.message,
				verdict{module, "step", 0, "", nil}, verdict{w.heroTree(t, a), "obey", vin, "", nil},
				verdict{w.heroTree(t, b), "obey", vin + 1, "", nil})
		})
	}
	t.Run("module step behind another input", func(t *testing.T) {
		tx := vmtest.Tx{Inputs: []vmtest.Input{{Script: otherScript, Value: 330}, lead}, Outputs: []vmtest.Output{leadingOut}}
		w.check(t, "M1", tx.Build(t), f.T, 0, "", verdict{module, "step", 1, "module leads", nil})
	})
	t.Run("module pending in a registration proof", func(t *testing.T) {
		pending := lead
		pending.Function = "pending"
		tx := vmtest.Tx{Proof: true, Inputs: []vmtest.Input{pending}, Outputs: []vmtest.Output{leadingOut}}
		w.check(t, "M2", tx.Build(t), f.T, 0, register, verdict{module, "pending", 1, "pending only", nil})
	})
}

func TestHeroAbort(t *testing.T) {
	w := load(t)
	f := w.f.Sessions
	serial := num(t, w.f.Hero.Serial)
	sh, idle := unhex(t, f.Idle.Sheet), unhex(t, f.Idle.State)
	st := unhex(t, f.Entry.State)
	start := func() heroCase {
		return heroCase{
			fn: "abort", serial: serial, tree: serial, assets: w.heroCoin(serial), clock: f.T + f.Terms.Length, expiry: f.T + 86_016,
			sheets: [][]byte{sh}, states: [][]byte{st}, witness: map[string][]byte{"slot": vmtest.ScriptInt(t, 0)},
			outs:      []vmtest.Output{w.heroOutput(t, serial, heroValue)},
			outSheets: [][]byte{sh}, outStates: [][]byte{unhex(t, f.Entry.Cleared)},
		}
	}
	w.runHero(t, start, []heroRow{
		{"A1", "anyone aborts at the deadline", nil, "", nil},
		{"A2", "one second before the deadline", func(c *heroCase) { c.clock-- }, "deadline passed or renewal due", nil},
		{"A3", "hero is idle", func(c *heroCase) { c.states[0] = idle }, "mode is in a session", nil},
		{"A4", "second input", func(c *heroCase) {
			c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}}
		}, "one input", nil},
		{"A5", "state kept instead of cleared", func(c *heroCase) { c.outStates[0] = st }, "state cleared", nil},
		{"A6", "roll record written", func(c *heroCase) { c.outRolls = [][]byte{stepRoll(serial)} }, "no roll record", nil},
		{"A7", "hero value changed", func(c *heroCase) { c.outs[0].Value-- }, "hero continues", []string{"source value"}},
		{"A8", "inside a proof", func(c *heroCase) { c.proof, c.message = true, register }, "not in a proof", nil},
		{"A9", "sheet changed", func(c *heroCase) { c.outSheets[0] = patch(sh, 8, w.receiver.pub...) }, "sheet identical", nil},
		{"A10", "extra sheet record", func(c *heroCase) { c.outSheets = append(c.outSheets, sh) }, "sheet identical", nil},
		{"A11", "extra state record", func(c *heroCase) { c.outStates = append(c.outStates, c.outStates[0]) }, "state cleared", nil},
		{"A12", "round cleared with the session", func(c *heroCase) {
			c.outStates[0] = patch(c.outStates[0], 32, le(0, 8)...)
		}, "state cleared", nil},
		{"A13", "made another asset", func(c *heroCase) { extraGroups(c, 1) }, "nothing made or destroyed", nil},
		{"A14", "seventeen asset groups", func(c *heroCase) { extraGroups(c, 16) }, "at most 16 asset groups", nil},
		{"A15", "only one HERO unit", func(c *heroCase) { c.assets = w.heroCoin(1) }, "a hero", nil},
		{"A16", "slot past the sheets", func(c *heroCase) { c.sheets[0] = sh[:121] }, "slot in range", nil},
		{"A17", "sheet slot for another hero", func(c *heroCase) { c.sheets[0] = patch(sh, 0, le(serial+1, 8)...) }, "slot holds my record", nil},
		{"A18", "slot past the states", func(c *heroCase) { c.states[0] = st[:110] }, "slot in range", nil},
		{"A19", "state slot for another hero", func(c *heroCase) { c.states[0] = patch(st, 0, le(serial+1, 8)...) }, "slot holds my record", nil},
	})
}
