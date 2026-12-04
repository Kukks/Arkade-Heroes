package vm

import (
	"encoding/binary"
	"encoding/json"
	"os"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/btcsuite/btcd/psbt/v2"
)

type deathFixture struct {
	Seed, Survivor, Dead, Absorbed string
	Chance                         int64
	Outside                        struct{ Expressed, WrongHidden, SameTier, LowerTier string }
}

type deathHero struct {
	serial         int64
	fn             string
	assets         []vmtest.Asset
	sheets, states [][]byte
	partnerIndex   int64
}

// deathCase is a step led by the rigged module: inputs before, the heroes, inputs after.
// A refusing row checks heroes[focus]; an accepting row checks every input.
type deathCase struct {
	before, after         []vmtest.Input
	heroes                []deathHero
	focus                 int
	outs                  []vmtest.Output
	sheets, states, rolls [][]byte
	groups                asset.Packet
	clock                 int64
	proof                 bool
	message               string
}

type deathRow struct {
	id, name string
	mutate   func(*deathCase)
	want     string
	vm       []string
}

func (w *world) deathTx(t *testing.T, c deathCase) *psbt.Packet {
	inputs := append([]vmtest.Input{}, c.before...)
	for _, h := range c.heroes {
		inputs = append(inputs, vmtest.Input{
			Instance: w.heroTree(t, h.serial), Function: h.fn, Value: heroValue, Assets: h.assets,
			Packets: packets(h.sheets, h.states, nil),
			Witness: w.heroArt.Witness(t, h.fn, map[string][]byte{
				"partnerIndex": vmtest.ScriptInt(t, h.partnerIndex), "slot": vmtest.ScriptInt(t, 0), "partnerSlot": vmtest.ScriptInt(t, 0),
			}),
		})
	}
	return vmtest.Tx{
		Proof: c.proof, Inputs: append(inputs, c.after...), Outputs: c.outs, Groups: c.groups,
		Packets: packets(c.sheets, c.states, c.rolls),
	}.Build(t)
}

func (w *world) runDeath(t *testing.T, start func() deathCase, rows []deathRow) {
	for _, r := range rows {
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			c := start()
			if r.mutate != nil {
				r.mutate(&c)
			}
			offset := 0
			if c.proof {
				offset = 1
			}
			var verdicts []verdict
			if r.want == "" {
				for i, in := range append(append([]vmtest.Input{}, c.before...), c.after...) {
					if in.Function != "" {
						vin := i + offset
						if i >= len(c.before) {
							vin += len(c.heroes)
						}
						verdicts = append(verdicts, verdict{in.Instance, in.Function, vin, "", nil})
					}
				}
			}
			for i, h := range c.heroes {
				if r.want == "" || i == c.focus {
					verdicts = append(verdicts, verdict{w.heroTree(t, h.serial), h.fn, len(c.before) + i + offset, r.want, r.vm})
				}
			}
			w.check(t, r.id, w.deathTx(t, c), c.clock, 0, c.message, verdicts...)
		})
	}
}

func TestHeroDeath(t *testing.T) {
	w := load(t)
	f := w.f.Sessions
	raw, err := os.ReadFile("testdata/death.json")
	if err != nil {
		t.Fatal(err)
	}
	var fx deathFixture
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatal(err)
	}
	a, b := num(t, w.f.Hero.Serial), num(t, f.Pair.Serial)
	sa, sb, absorbed := unhex(t, fx.Survivor), unhex(t, fx.Dead), unhex(t, fx.Absorbed)
	rigged := vmtest.Compile(t, "../contracts/rigged.ark")
	module := vmtest.Tree(t, rigged, nil, w.server, w.emu.PubKey())
	program := module.PkScript[2:]
	pa := patch(unhex(t, f.Pair.OrderState), 40, program...)
	pb := patch(unhex(t, f.Pair.AcceptState), 40, program...)
	cleared := unhex(t, f.Pair.OrderCleared)
	solo := patch(unhex(t, f.Entry.State), 40, program...)
	deadline, floor := f.T+f.Terms.Length, heroValue-f.Terms.Stake
	lead := vmtest.Input{Instance: module, Function: "step", Value: laneValue}
	leadingOut := vmtest.Output{Script: module.PkScript, Value: laneValue}
	pair := func() deathCase {
		return deathCase{
			before: []vmtest.Input{lead},
			heroes: []deathHero{
				{serial: a, fn: "obeyAbsorb", assets: w.heroCoin(a), sheets: [][]byte{sa}, states: [][]byte{pa}, partnerIndex: 2},
				{serial: b, fn: "obeyDeath", assets: w.heroCoin(b), sheets: [][]byte{sb}, states: [][]byte{pb}, partnerIndex: 1},
			},
			focus:  1,
			outs:   []vmtest.Output{leadingOut, w.heroOutput(t, a, heroValue), {Script: p2tr(w.receiver.program), Value: heroValue}},
			sheets: [][]byte{absorbed}, states: [][]byte{cleared},
			clock: f.T,
		}
	}
	alone := func() deathCase {
		return deathCase{
			before: []vmtest.Input{lead},
			heroes: []deathHero{{serial: a, fn: "obeyDeath", assets: w.heroCoin(a), sheets: [][]byte{sa}, states: [][]byte{solo}}},
			outs:   []vmtest.Output{leadingOut, {Script: p2tr(w.owner.program), Value: heroValue}},
			clock:  f.T,
		}
	}
	// The payout or continuation at output i takes sats; the module's output takes the rest.
	withValue := func(i int, sats int64) func(*deathCase) {
		return func(c *deathCase) {
			c.outs[0].Value += c.outs[i].Value - sats
			c.outs[i].Value = sats
		}
	}
	dyingFirst := func(c *deathCase) {
		c.heroes[0], c.heroes[1] = c.heroes[1], c.heroes[0]
		c.heroes[0].partnerIndex, c.heroes[1].partnerIndex = 2, 1
		c.outs[1], c.outs[2] = c.outs[2], c.outs[1]
		c.focus = 1 - c.focus
	}
	dyingState := func(offset int, value ...byte) func(*deathCase) {
		return func(c *deathCase) { c.heroes[1].states = [][]byte{patch(pb, offset, value...)} }
	}
	survivorState := func(offset int, value ...byte) func(*deathCase) {
		return func(c *deathCase) { c.heroes[0].states = [][]byte{patch(pa, offset, value...)} }
	}
	bag := vmtest.Asset{ID: w.bag, Amount: 10}
	withBag := func(c *deathCase) {
		c.heroes[1].assets = w.heroCoin(b, bag)
		c.outs[2].Assets = []vmtest.Asset{bag}
	}
	bags := func(n int) func(*deathCase) {
		return func(c *deathCase) {
			c.heroes[1].assets = w.heroCoin(b, w.bags(n)...)
			c.outs[2].Assets = w.bags(n)
		}
	}
	survivorBag := func(c *deathCase) {
		c.heroes[0].assets = w.heroCoin(a, bag)
		c.outs[1].Assets = w.heroCoin(a, bag)
	}
	other := sheet(base+99, w.stranger.pub, w.stranger.program, make([]byte, 32), 0, 0, 0)
	otherState := patch(pa, 0, le(base+99, 8)...)
	extraGroups := func(c *deathCase, count int) {
		for range count {
			c.groups = append(c.groups, issue(0, 1))
		}
	}
	inputRows := func(id string, i int, whose string, sheet, state, otherSheet, otherState []byte) []deathRow {
		set := func(f func(*deathHero)) func(*deathCase) { return func(c *deathCase) { f(&c.heroes[i]) } }
		return []deathRow{
			{id + "a", whose + " coin holds one HERO unit", set(func(h *deathHero) { h.assets = w.heroCoin(1) }), "a hero", nil},
			{id + "b", whose + " slot past the sheets", set(func(h *deathHero) { h.sheets = [][]byte{sheet[:121]} }), "slot in range", nil},
			{id + "c", whose + " sheet slot for another hero", set(func(h *deathHero) { h.sheets = [][]byte{otherSheet} }), "slot holds my record", nil},
			{id + "d", whose + " slot past the states", set(func(h *deathHero) { h.states = [][]byte{state[:110]} }), "slot in range", nil},
			{id + "e", whose + " state slot for another hero", set(func(h *deathHero) { h.states = [][]byte{otherState} }), "slot holds my record", nil},
		}
	}

	t.Run("accepted", func(t *testing.T) {
		w.runDeath(t, pair, []deathRow{
			{"D1", "dying hero at input 2 paid its input value, survivor absorbs and its session is cleared", nil, "", nil},
			{"D2", "survivor absorbs nothing", func(c *deathCase) { c.sheets = [][]byte{sa} }, "", nil},
			{"D3", "dying hero at input 1", dyingFirst, "", nil},
			{"D4", "dying hero's bag asset paid out with it", withBag, "", nil},
			{"D5", "payout at the floor", withValue(2, floor), "", nil},
			{"D7", "survivor writes its stage-one roll", func(c *deathCase) { c.rolls = [][]byte{stepRoll(a)} }, "", nil},
			{"D8", "six bag kinds paid out", bags(6), "", nil},
			{"D9", "survivor continues at its floor", withValue(1, floor), "", nil},
			{"D12", "survivor carries its bag asset through the step", survivorBag, "", nil},
		})
		w.runDeath(t, alone, []deathRow{
			{"D10", "a solo hero dies", nil, "", nil},
			{"D11", "a solo hero dies at the floor with a bag asset", func(c *deathCase) {
				c.heroes[0].assets = w.heroCoin(a, bag)
				c.outs[1].Assets = []vmtest.Asset{bag}
				withValue(1, floor)(c)
			}, "", nil},
		})
	})

	t.Run("obeyDeath", func(t *testing.T) {
		w.runDeath(t, pair, append(append(inputRows("K29", 1, "own", sb, pb, sa, pa), inputRows("K33", 0, "partner", sa, pa, sb, pb)...), []deathRow{
			{"K1", "death flag 0", dyingState(100, 0), "death allowed", nil},
			{"K2", "hero asset burned by one unit more", func(c *deathCase) {
				c.before[0].Assets = []vmtest.Asset{{ID: w.hero, Amount: 1}}
			}, "dying hero burned", nil},
			{"K3", "hero asset burned by one unit less", func(c *deathCase) {
				c.outs[0].Assets = []vmtest.Asset{{ID: w.hero, Amount: 1}}
			}, "dying hero burned", nil},
			{"K4", "hero asset not burned, kept by the module", func(c *deathCase) { c.outs[0].Assets = w.heroCoin(b) }, "dying hero burned", nil},
			{"K5", "another asset issued beside", func(c *deathCase) { extraGroups(c, 1) }, "nothing else made or destroyed", nil},
			{"K6", "another asset burned beside", func(c *deathCase) { c.before[0].Assets = []vmtest.Asset{bag} }, "nothing else made or destroyed", nil},
			{"K7", "payout to the program of the partner's sheet", func(c *deathCase) {
				c.outs[2].Script = p2tr(w.owner.program)
			}, "payout to the owner", nil},
			{"K8", "payout one sat below the floor", withValue(2, floor-1), "value not below floor", nil},
			{"K9", "payout one sat above the input value", withValue(2, heroValue+1), "value not above input", nil},
			{"K10", "payout missing the bag asset, the module keeps it", func(c *deathCase) {
				withBag(c)
				c.outs[2].Assets, c.outs[0].Assets = nil, []vmtest.Asset{bag}
			}, "payout holds the bag", nil},
			{"K11", "payout's bag amount one short", func(c *deathCase) {
				withBag(c)
				c.outs[2].Assets, c.outs[0].Assets = []vmtest.Asset{{ID: w.bag, Amount: 9}}, []vmtest.Asset{{ID: w.bag, Amount: 1}}
			}, "payout holds the bag", nil},
			{"K12", "payout holds an extra asset from the module", func(c *deathCase) {
				c.before[0].Assets = w.bags(1)
				c.outs[2].Assets = w.bags(1)
			}, "payout holds nothing else", nil},
			{"K13", "seven bag kinds", bags(7), "at most six bag assets", nil},
			{"K14", "its sheet left in packet 72", func(c *deathCase) { c.sheets = [][]byte{absorbed, sb} }, "no sheet with my serial", nil},
			{"K15", "its state left in packet 73", func(c *deathCase) { c.states = [][]byte{pa, pb} }, "no state with my serial", nil},
			{"K16", "its roll left in packet 74", func(c *deathCase) { c.rolls = [][]byte{stepRoll(b)} }, "no roll with my serial", nil},
			{"K17", "a fourth input", func(c *deathCase) {
				c.after = []vmtest.Input{{Script: otherScript, Value: 1000}}
			}, "pair: exactly three inputs", nil},
			{"K18", "inside a proof", func(c *deathCase) { c.proof, c.message = true, register }, "not in a proof", nil},
			{"K19", "deadline reached", func(c *deathCase) { c.clock = deadline }, "deadline not passed", nil},
			{"K20", "hero is idle", dyingState(31, 0), "mode is in a session", nil},
			{"K21", "module program differs", func(c *deathCase) {
				c.before[0] = vmtest.Input{Script: otherScript, Value: laneValue}
			}, "input 0 is the session module", nil},
			{"K22", "partner is the dying hero", dyingState(84, le(b, 8)...), "partner is another hero", nil},
			{"K23", "partner index is the module", func(c *deathCase) { c.heroes[1].partnerIndex = 0 }, "partner index distinct", nil},
			{"K24", "partner index is the dying hero", func(c *deathCase) { c.heroes[1].partnerIndex = 2 }, "partner index distinct", nil},
			{"K25", "partner input holds another serial", func(c *deathCase) {
				c.heroes[0].serial, c.heroes[0].assets = a+1, w.heroCoin(a+1)
				c.heroes[0].sheets, c.heroes[0].states = [][]byte{patch(sa, 0, le(a+1, 8)...)}, [][]byte{patch(pa, 0, le(a+1, 8)...)}
			}, "partner holds partner serial", nil},
			{"K26", "partner from another session", survivorState(80, le(f.Pair.Nonce+1, 4)...), "partner same session id", nil},
			{"K27", "partner names another hero", survivorState(84, le(b+1, 8)...), "partner names me", nil},
			{"K28", "seventeen asset groups", func(c *deathCase) { extraGroups(c, 16) }, "at most 16 asset groups", nil},
			{"K34", "packet 72 ends in a partial record", func(c *deathCase) { c.sheets = [][]byte{absorbed, sb[:10]} }, "whole records, at most four", nil},
			{"K35", "packet 73 ends in a partial record", func(c *deathCase) { c.states = [][]byte{pa, pb[:10]} }, "whole records, at most four", nil},
			{"K36", "packet 74 holds a partial record", func(c *deathCase) { c.rolls = [][]byte{stepRoll(a)[:10]} }, "whole records, at most four", nil},
			{"K37", "two sheets with its serial in packet 72", func(c *deathCase) { c.sheets = [][]byte{absorbed, sb, sb} }, "at most one record with my serial", nil},
			{"K38", "two states with its serial in packet 73", func(c *deathCase) { c.states = [][]byte{pa, pb, pb} }, "at most one record with my serial", nil},
			{"K39", "two rolls with its serial in packet 74", func(c *deathCase) { c.rolls = [][]byte{stepRoll(b), stepRoll(b)} }, "at most one record with my serial", nil},
			{"K40", "payout to its owner's program at witness version 0", func(c *deathCase) {
				c.outs[2].Script = append([]byte{0x00, 0x20}, w.receiver.program...)
			}, "payout to the owner", nil},
		}...))
		w.runDeath(t, alone, []deathRow{
			{"K30", "module at input 1, the hero at input 0", func(c *deathCase) {
				c.before, c.after = nil, c.before
				c.outs[0], c.outs[1] = c.outs[1], c.outs[0]
			}, "module is input 0", nil},
			{"K31", "a third input beside a solo hero", func(c *deathCase) {
				c.after = []vmtest.Input{{Script: otherScript, Value: 1000}}
			}, "solo: exactly two inputs", nil},
			{"K32", "solo death flag 0", func(c *deathCase) { c.heroes[0].states = [][]byte{patch(solo, 100, 0)} }, "death allowed", nil},
		})
	})

	t.Run("obeyAbsorb", func(t *testing.T) {
		absorbing := func() deathCase {
			c := pair()
			c.focus = 0
			return c
		}
		w.runDeath(t, absorbing, append(append(inputRows("B34", 0, "own", sa, pa, sb, pb), inputRows("B35", 1, "partner", sb, pb, sa, pa)...), []deathRow{
			{"B1", "its own death flag 0", survivorState(100, 0), "death allowed", nil},
			{"B2", "the group falls by its own serial", func(c *deathCase) {
				c.outs[1].Assets, c.outs[2].Assets = nil, w.heroCoin(b)
			}, "dying hero burned", nil},
			{"B3", "the group does not fall", func(c *deathCase) { c.outs[0].Assets = w.heroCoin(b) }, "dying hero burned", nil},
			{"B4", "another asset issued beside", func(c *deathCase) { extraGroups(c, 1) }, "nothing else made or destroyed", nil},
			{"B5", "an expressed allele changed", func(c *deathCase) {
				c.sheets = [][]byte{unhex(t, fx.Outside.Expressed)}
			}, "genome within the absorb bound", nil},
			{"B6", "a hidden allele that is not the dead hero's expressed one", func(c *deathCase) {
				c.sheets = [][]byte{unhex(t, fx.Outside.WrongHidden)}
			}, "genome within the absorb bound", nil},
			{"B7", "the dead hero's allele of the same tier", func(c *deathCase) {
				c.sheets = [][]byte{unhex(t, fx.Outside.SameTier)}
			}, "genome within the absorb bound", nil},
			{"B8", "the dead hero's allele of a lower tier", func(c *deathCase) {
				c.sheets = [][]byte{unhex(t, fx.Outside.LowerTier)}
			}, "genome within the absorb bound", nil},
			{"B9", "owner key changed", func(c *deathCase) {
				c.sheets = [][]byte{patch(absorbed, 8, w.stranger.pub...)}
			}, "sheet identical but the genome", nil},
			{"B10", "generation changed", func(c *deathCase) {
				c.sheets = [][]byte{patch(absorbed, 120, absorbed[120]+1)}
			}, "sheet identical but the genome", nil},
			{"B11", "a second record in packet 72", func(c *deathCase) { c.sheets = append(c.sheets, other) }, "packet holds exactly n records", nil},
			{"B12", "a second record in packet 73", func(c *deathCase) { c.states = append(c.states, otherState) }, "packet holds exactly n records", nil},
			{"B13", "a roll record at stage 0", func(c *deathCase) { c.rolls = [][]byte{roll(a, 0)} }, "roll stage is not entry", nil},
			{"B14", "a roll for another hero", func(c *deathCase) { c.rolls = [][]byte{stepRoll(base + 99)} }, "roll at my position", nil},
			{"B15", "a second roll record", func(c *deathCase) {
				c.rolls = [][]byte{stepRoll(a), stepRoll(base + 99)}
			}, "packet holds exactly n records", nil},
			{"B16", "partner from another session", dyingState(80, le(f.Pair.Nonce+1, 4)...), "partner same session id", nil},
			{"B17", "partner names another hero", dyingState(84, le(a+1, 8)...), "partner names me", nil},
			{"B18", "two inputs", func(c *deathCase) {
				c.heroes, c.outs = c.heroes[:1], c.outs[:2]
			}, "pair: exactly three inputs", nil},
			{"B19", "inside a proof", func(c *deathCase) { c.proof, c.message = true, register }, "not in a proof", nil},
			{"B20", "deadline reached", func(c *deathCase) { c.clock = deadline }, "deadline not passed", nil},
			{"B21", "state awards more experience", func(c *deathCase) {
				xp := binary.LittleEndian.Uint32(cleared[8:12])
				c.states = [][]byte{patch(cleared, 8, le(int64(xp)+1, 4)...)}
			}, "state cleared", nil},
			{"B37", "survivor's state kept, its session left open", func(c *deathCase) { c.states = [][]byte{pa} }, "state cleared", nil},
			{"B22", "continuation rerouted", func(c *deathCase) { c.outs[1].Script = otherScript }, "hero continues", []string{"source script"}},
			{"B23", "continuation one sat below the floor", withValue(1, floor-1), "value not below floor", nil},
			{"B24", "continuation one sat above the input value", withValue(1, heroValue+1), "value not above input", nil},
			{"B25", "a solo hero beside a dying one", survivorState(84, le(0, 8)...), "partner holds partner serial", nil},
			{"B26", "partner index is the module", func(c *deathCase) { c.heroes[0].partnerIndex = 0 }, "partner index distinct", nil},
			{"B27", "packet 72 missing", func(c *deathCase) { c.sheets = nil }, "bytes sheet = pos(tx.packet(72), 122, 1, 0);", nil},
			{"B28", "module at input 1", func(c *deathCase) {
				c.before, c.heroes = nil, []deathHero{c.heroes[0]}
				c.after = []vmtest.Input{lead}
				c.outs = []vmtest.Output{c.outs[1], leadingOut}
			}, "module is input 0", nil},
			{"B29", "hero is idle", survivorState(31, 0), "mode is in a session", nil},
			{"B30", "module program differs", func(c *deathCase) {
				c.before[0] = vmtest.Input{Script: otherScript, Value: laneValue}
			}, "input 0 is the session module", nil},
			{"B32", "its partner field names itself", survivorState(84, le(a, 8)...), "partner is another hero", nil},
			{"B33", "seventeen asset groups", func(c *deathCase) { extraGroups(c, 16) }, "at most 16 asset groups", nil},
			{"B36", "survivor's bag asset moved to the module", func(c *deathCase) {
				survivorBag(c)
				c.outs[1].Assets, c.outs[0].Assets = w.heroCoin(a), []vmtest.Asset{bag}
			}, "hero continues", []string{"source assets"}},
		}...))
	})

	t.Run("plain obey beside a dying partner", func(t *testing.T) {
		w.runDeath(t, pair, []deathRow{
			{"B31", "survivor runs obey, records kept for both", func(c *deathCase) {
				c.heroes[0].fn, c.focus = "obey", 0
				c.sheets, c.states = [][]byte{sa, sb}, [][]byte{pa, pb}
			}, "nothing made or destroyed", nil},
		})
	})
}
