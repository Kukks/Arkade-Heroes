package vm

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"maps"
	"math/big"
	"os"
	"slices"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/btcsuite/btcd/psbt/v2"
)

type duelSession struct {
	Stake                               int64
	States, Cleared, Rolls, Concessions []string
}

type duelRun struct {
	duelSession
	Stage, Winner int
	Next          []string
}

type duelFixture struct {
	WorldID, Module                                     string
	T, Length, Value, RenewWindow, PoolWindow, RoundCap int64
	Heroes                                              []struct{ Serial, Sheet string }
	AcceptorRating                                      int64
	Friendly                                            struct {
		duelSession
		Signature string
		Revealed  []string
	}
	Staked, Forfeit duelSession
	Runs            map[string]duelRun
	CapFour         duelRun
	CapWinners      struct {
		duelSession
		Runs [][]string
	}
	Gear struct {
		Revealed map[string][]string
		Run      struct {
			duelSession
			Next []string
		}
		Boots struct {
			duelSession
			Revealed []string
		}
	}
}

type duel struct {
	*world
	f          duelFixture
	art        *vmtest.Artifact
	inst       *vmtest.Instance
	program    []byte
	serials    [2]int64
	sheets     [2][]byte
	keys       [2]party
	total, ran int
}

// duelCase is one Duel step; heroes are 0 (the challenger) and 1 (the acceptor), order puts them at inputs 1 and 2.
type duelCase struct {
	fn                             string
	args                           map[string][]byte
	order                          [2]int
	assets                         [2][]vmtest.Asset
	sheets, states, rolls          [2][]byte
	outs                           []vmtest.Output
	outSheets, outStates, outRolls [][]byte
	duelAt                         int
	extra                          []vmtest.Input
	proof                          bool
	message                        string
	clock, expiry                  int64
	bound, carryBy                 int64
}

type duelRow struct {
	id, name string
	mutate   func(*duelCase)
	want     string
}

func loadDuel(t *testing.T) *duel {
	w := load(t)
	d := &duel{world: w, keys: [2]party{w.owner, w.receiver}}
	raw, err := os.ReadFile("testdata/duel.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &d.f); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(unhex(t, d.f.WorldID), w.worldID) || d.f.RenewWindow != heroRenewWindow || d.f.Value != heroValue {
		t.Fatal("duel fixture disagrees with the kernel fixture")
	}
	for h, hero := range d.f.Heroes {
		d.serials[h], d.sheets[h] = num(t, hero.Serial), unhex(t, hero.Sheet)
	}
	d.art = vmtest.Compile(t, "../../contracts/modules/duel.ark")
	d.bind(t, d.f.RoundCap)
	return d
}

func (d *duel) bind(t *testing.T, roundCap int64) {
	w := d.world
	values := map[string][]byte{
		"worldId": w.worldID, "publisher": w.publisher.pub,
		"beaconGenesis": vmtest.ScriptInt(t, w.f.Beacon.Genesis), "beaconPeriod": vmtest.ScriptInt(t, w.f.Beacon.Period),
		"renewWindow": vmtest.ScriptInt(t, heroRenewWindow), "poolWindow": vmtest.ScriptInt(t, d.f.PoolWindow),
		"roundCap": vmtest.ScriptInt(t, roundCap),
	}
	vmtest.PutAssetID(t, values, "heroAsset", w.hero)
	values["gear"] = gearTxid[:]
	for _, coord := range []string{"xC1", "xC0", "yC1", "yC0"} {
		n, ok := new(big.Int).SetString(w.f.Beacon.PK[coord], 10)
		if !ok {
			t.Fatalf("beacon pk %s", coord)
		}
		values["beacon."+coord] = vmtest.ScriptBigInt(t, n)
	}
	d.inst = vmtest.Tree(t, d.art, values, w.server, w.emu.PubKey())
	d.program = d.inst.PkScript[2:]
}

func (c *duelCase) inOrder(records [2][]byte) [][]byte {
	return [][]byte{records[c.order[0]], records[c.order[1]]}
}

func (c *duelCase) out(hero int) *vmtest.Output { return &c.outs[1+slices.Index(c.order[:], hero)] }

// step is fn over session s with the records kept; the client's records carry a placeholder module program.
func (d *duel) step(t *testing.T, fn string, s duelSession, order [2]int) duelCase {
	c := duelCase{
		fn: fn, args: map[string][]byte{}, order: order, sheets: d.sheets,
		clock: d.f.T + 60, expiry: d.f.T + d.f.Length + heroRenewWindow,
		outs: []vmtest.Output{{Script: d.inst.PkScript, Value: carrier}},
	}
	for h := range 2 {
		c.assets[h] = d.heroCoin(d.serials[h])
		c.states[h] = patch(unhex(t, s.States[h]), 40, d.program...)
		c.rolls[h] = unhex(t, s.Rolls[h])
	}
	for _, h := range order {
		c.outs = append(c.outs, d.heroOutput(t, d.serials[h], heroValue))
	}
	c.outSheets, c.outStates = c.inOrder(c.sheets), c.inOrder(c.states)
	return c
}

func (d *duel) settle(t *testing.T, c *duelCase, s duelSession, loser int) {
	c.out(loser).Value = heroValue - s.Stake
	c.outStates = c.inOrder([2][]byte{unhex(t, s.Cleared[0]), unhex(t, s.Cleared[1])})
	if s.Stake > 0 {
		c.outs = append(c.outs, vmtest.Output{Script: p2tr(d.sheets[1-loser][40:72]), Value: s.Stake})
	}
}

func duelConcession(worldID, program, sid []byte, serial int64) []byte {
	return digest(0, worldID, []byte{0x40}, program, sid, le(serial, 8))
}

func (d *duel) concede(t *testing.T, c *duelCase, who int, signer party, msg []byte) {
	c.args["who"], c.args["sig"] = vmtest.ScriptInt(t, int64(who)), vmtest.SignBIP340(t, signer.priv, msg)
}

func (d *duel) build(t *testing.T, c duelCase) *psbt.Packet {
	args := map[string][]byte{"slot1": vmtest.ScriptInt(t, int64(c.order[0])), "slot2": vmtest.ScriptInt(t, int64(c.order[1]))}
	maps.Copy(args, c.args)
	rolls, bound, held := carriedBy(c.rolls, c.order, c.states, c.bound)
	creating := packets(c.sheets[:], c.states[:], rolls, bound...)
	var inputs []vmtest.Input
	for i, h := range c.order {
		inputs = append(inputs, vmtest.Input{
			Instance: d.heroTree(t, d.serials[h]), Function: "obey", Value: heroValue, Assets: c.assets[h], Packets: creating,
			Witness: d.heroArt.Witness(t, "obey", map[string][]byte{
				"partnerIndex": vmtest.ScriptInt(t, int64(2-i)), "slot": vmtest.ScriptInt(t, int64(h)), "partnerSlot": vmtest.ScriptInt(t, int64(1-h)),
			}),
		})
	}
	lead := vmtest.Input{Instance: d.inst, Function: c.fn, Value: carrier, Witness: d.art.Witness(t, c.fn, args)}
	inputs = append(slices.Insert(inputs, c.duelAt, lead), c.extra...)
	return vmtest.Tx{Proof: c.proof, Inputs: inputs, Outputs: c.outs, Packets: packets(c.outSheets, c.outStates, c.outRolls, carry(c.outRolls, c.expiry, held, c.carryBy)...)}.Build(t)
}

// rows checks the Duel coin's verdict, and on an accepted row both heroes' obey too.
func (d *duel) rows(t *testing.T, start func() duelCase, rows ...duelRow) {
	for _, r := range rows {
		d.total++
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			d.ran++
			c := start()
			if r.mutate != nil {
				r.mutate(&c)
			}
			vin := c.duelAt
			if c.proof {
				vin++
			}
			verdicts := []verdict{{d.inst, c.fn, vin, r.want, nil}}
			for i, h := range c.order {
				if r.want == "" {
					verdicts = append(verdicts, verdict{d.heroTree(t, d.serials[h]), "obey", vin + 1 + i, "", nil})
				}
			}
			d.check(t, r.id, d.build(t, c), c.clock, c.expiry, c.message, verdicts...)
		})
	}
}

func (d *duel) signed(t *testing.T, start func() signedCase, rows ...signedRow) {
	for i := range rows {
		mutate := rows[i].mutate
		rows[i].mutate = func(c *signedCase) {
			d.ran++
			if mutate != nil {
				mutate(c)
			}
		}
	}
	d.total += len(rows)
	d.runSigned(t, start, rows)
}

func duelTagged(tag string, rows ...duelRow) []duelRow {
	out := slices.Clone(rows)
	for i := range out {
		out[i].id += "." + tag
	}
	return out
}

type duelInputOrder struct {
	suffix, tag string
	order       [2]int
}

var duelOrders = []duelInputOrder{{"a", "challenger first", [2]int{0, 1}}, {"b", "acceptor first", [2]int{1, 0}}}

func (o duelInputOrder) rows(rows ...duelRow) []duelRow {
	out := slices.Clone(rows)
	for i := range out {
		out[i].id, out[i].name = out[i].id+o.suffix, out[i].name+", "+o.tag
	}
	return out
}

func TestDuel(t *testing.T) {
	d := loadDuel(t)
	f := d.f
	for fn, script := range d.inst.Scripts {
		t.Logf("SIZE Duel.%s %d bytes", fn, len(script))
	}
	pair := func(records []string) [2][]byte { return [2][]byte{unhex(t, records[0]), unhex(t, records[1])} }
	friendly, staked, forfeit := f.Friendly.duelSession, f.Staked, f.Forfeit
	sig, rating := unhex(t, f.Friendly.Signature), f.AcceptorRating

	conceded := func(s duelSession, order [2]int, loser int) func() duelCase {
		return func() duelCase {
			c := d.step(t, "concede", s, order)
			d.concede(t, &c, 1+slices.Index(order[:], loser), d.keys[loser], duelConcession(d.worldID, d.program, c.states[loser][72:84], d.serials[loser]))
			d.settle(t, &c, s, loser)
			return c
		}
	}
	forfeited := func(order [2]int) func() duelCase {
		return func() duelCase {
			c := d.step(t, "forfeit", forfeit, order)
			d.settle(t, &c, forfeit, 1)
			return c
		}
	}
	revealed := func(order [2]int) func() duelCase {
		return func() duelCase {
			c := d.step(t, "reveal", friendly, order)
			c.args["sig"], c.outRolls = sig, c.inOrder(pair(f.Friendly.Revealed))
			return c
		}
	}
	running := func(kind string, order [2]int) func() duelCase {
		return func() duelCase {
			r := f.Runs[kind]
			c := d.step(t, "run", r.duelSession, order)
			if r.Next != nil {
				c.outRolls = c.inOrder(pair(r.Next))
			} else {
				d.settle(t, &c, r.duelSession, 1-r.Winner)
			}
			return c
		}
	}

	t.Run("the client's concession digests", func(t *testing.T) {
		for _, s := range []duelSession{friendly, staked, forfeit} {
			for h := range 2 {
				want := duelConcession(d.worldID, unhex(t, f.Module), unhex(t, s.States[h])[72:84], d.serials[h])
				if !bytes.Equal(unhex(t, s.Concessions[h]), want) {
					t.Fatalf("hero %d: client digest %s, Go %x", h, s.Concessions[h], want)
				}
			}
		}
	})

	for _, o := range duelOrders {
		for _, r := range []struct {
			id, name string
			start    func() duelCase
		}{
			{"D1", "the challenger concedes, no stake", conceded(friendly, o.order, 0)},
			{"D2", "the acceptor concedes, no stake", conceded(friendly, o.order, 1)},
			{"D3", "the challenger concedes its stake", conceded(staked, o.order, 0)},
			{"D4", "the acceptor concedes its stake", conceded(staked, o.order, 1)},
			{"D5", "the acceptor forfeits outside the band", forfeited(o.order)},
			{"D6", "reveal writes the stage-one records", revealed(o.order)},
			{"D7", "run continues", running("continues", o.order)},
			{"D8", "run settles on a knockout before the cap", running("knockout", o.order)},
			{"D9", "run reaches the cap and the decision", running("cap", o.order)},
			{"D10", "run reaches the cap tied, the challenger wins", running("tie", o.order)},
		} {
			d.rows(t, r.start, o.rows(duelRow{r.id, r.name, nil, ""})...)
		}
	}

	fourRounds := *d
	fourRounds.bind(t, 4)
	fourRounds.rows(t, func() duelCase {
		r := f.CapFour
		if r.Stage != 1 || r.Next != nil || !slices.Equal(r.Rolls, f.Runs["continues"].Rolls) {
			t.Fatal("cap 4 must settle from the same first run that continues at cap 20")
		}
		c := fourRounds.step(t, "run", r.duelSession, duelOrders[0].order)
		fourRounds.settle(t, &c, r.duelSession, 1-r.Winner)
		return c
	}, duelRow{"D11", "a four-round cap settles on its first run", nil, ""})

	t.Run("D12 one seed pays different winners at caps 4 and 20", func(t *testing.T) {
		fight := f.CapWinners
		if len(fight.Runs) != 5 {
			t.Fatalf("want five run inputs, got %d", len(fight.Runs))
		}
		for _, r := range []struct {
			cap          int64
			runs, winner int
		}{{cap: 4, runs: 1, winner: 1}, {cap: 20, runs: 5, winner: 0}} {
			t.Run(fmt.Sprintf("cap-%d", r.cap), func(t *testing.T) {
				version := *d
				version.bind(t, r.cap)
				for i, rolls := range fight.Runs[:r.runs] {
					s := fight.duelSession
					s.Rolls = rolls
					c := version.step(t, "run", s, duelOrders[0].order)
					name := "the fight continues with the next records"
					if i+1 == r.runs {
						name = "the fight settles and pays the winner"
						version.settle(t, &c, s, 1-r.winner)
					} else {
						c.outRolls = c.inOrder(pair(fight.Runs[i+1]))
					}
					version.rows(t, func() duelCase { return c }, duelRow{fmt.Sprintf("run-%d", i+1), name, nil, ""})
				}
			})
		}
	})

	knockoutLoser := 1 - f.Runs["knockout"].Winner
	for _, o := range duelOrders {
		for _, base := range []struct {
			fn    string
			start func() duelCase
		}{{"concede", conceded(staked, o.order, 0)}, {"forfeit", forfeited(o.order)}, {"reveal", revealed(o.order)}, {"run", running("continues", o.order)}} {
			second := func(c *duelCase, at int, value ...byte) {
				c.states[c.order[1]] = patch(c.states[c.order[1]], at, value...)
			}
			d.rows(t, base.start, duelTagged(base.fn, o.rows(
				duelRow{"DC1", "inside a proof", func(c *duelCase) { c.proof, c.message = true, register }, "not in a proof"},
				duelRow{"DC2", "the Duel coin at input 1", func(c *duelCase) { c.duelAt = 1 }, "duel coin leads"},
				duelRow{"DC3", "four inputs", func(c *duelCase) { c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}} }, "three inputs"},
				duelRow{"DC4", "the Duel coin's value changed", func(c *duelCase) { c.outs[0].Value++ }, "duel coin continues"},
				duelRow{"DC5", "the Duel coin's assets changed", func(c *duelCase) { c.outs[0].Assets = []vmtest.Asset{{ID: d.bag, Amount: 10}} }, "duel coin continues"},
				duelRow{"DC6", "the Duel coin's script changed", func(c *duelCase) { c.outs[0].Script = otherScript }, "duel coin continues"},
				duelRow{"DC7", "the Duel coin's expiry one second short", func(c *duelCase) { c.expiry-- }, "session ends before the renewal window"},
				duelRow{"DC8", "the first hero holds one HERO unit", func(c *duelCase) { c.assets[c.order[0]] = d.heroCoin(1) }, "a hero"},
				duelRow{"DC9", "the second hero holds one HERO unit", func(c *duelCase) { c.assets[c.order[1]] = d.heroCoin(1) }, "a hero"},
				duelRow{"DC10", "a slot past the records", func(c *duelCase) { c.args["slot1"] = vmtest.ScriptInt(t, 2) }, "slot in range"},
				duelRow{"DC11", "a negative slot", func(c *duelCase) { c.args["slot2"] = vmtest.ScriptInt(t, -1) }, "slot in range"},
				duelRow{"DC12", "a slot holding the other hero", func(c *duelCase) { c.args["slot2"] = vmtest.ScriptInt(t, int64(c.order[0])) }, "slot holds my record"},
				duelRow{"DC13", "a hero idle", func(c *duelCase) { second(c, 31, 1) }, "both in a session"},
				duelRow{"DC14", "a hero in another module's session", func(c *duelCase) { second(c, 40, otherScript[2:]...) }, "a session of this module"},
				duelRow{"DC15", "heroes from different sessions", func(c *duelCase) { second(c, 83, c.states[c.order[1]][83]^1) }, "one session"},
				duelRow{"DC16", "a death-flag session", func(c *duelCase) {
					c.states[0], c.states[1] = patch(c.states[0], 100, 1), patch(c.states[1], 100, 1)
				}, "no death"},
			)...)...)
		}

		for _, base := range []struct {
			fn    string
			loser int
			start func() duelCase
		}{{"concede", 0, conceded(staked, o.order, 0)}, {"forfeit", 1, forfeited(o.order)}, {"run", knockoutLoser, running("knockout", o.order)}} {
			l := base.loser
			d.rows(t, base.start, duelTagged(base.fn, o.rows(
				duelRow{"DS1", "the winner one sat below its input", func(c *duelCase) { c.out(1-l).Value-- }, "winner keeps its value"},
				duelRow{"DS2", "the loser one sat above its floor", func(c *duelCase) { c.out(l).Value++ }, "loser at its floor"},
				duelRow{"DS3", "the loser one sat below its floor", func(c *duelCase) { c.out(l).Value-- }, "loser at its floor"},
				duelRow{"DS4", "no payout with a stake", func(c *duelCase) { c.outs = c.outs[:3] }, "stake paid to the winner"},
				duelRow{"DS5", "the payout one sat short", func(c *duelCase) { c.outs[3].Value-- }, "stake paid to the winner"},
				duelRow{"DS6", "the payout to another program", func(c *duelCase) { c.outs[3].Script = otherScript }, "stake paid to the winner"},
				duelRow{"DS7", "the payout to the loser", func(c *duelCase) { c.outs[3].Script = p2tr(d.sheets[l][40:72]) }, "stake paid to the winner"},
				duelRow{"DS8", "the payout at witness version 0", func(c *duelCase) { c.outs[3].Script = cat([]byte{0, 32}, d.sheets[1-l][40:72]) }, "stake paid to the winner"},
				duelRow{"DS9", "the payout carries an asset", func(c *duelCase) { c.outs[3].Assets = []vmtest.Asset{{ID: d.bag, Amount: 10}} }, "stake paid to the winner"},
				duelRow{"DS10", "a roll written", func(c *duelCase) { c.outRolls = c.inOrder(c.rolls) }, "settled, no roll"},
				duelRow{"DS11", "a sheet changed", func(c *duelCase) { c.outSheets[1] = patch(c.outSheets[1], 8, d.stranger.pub...) }, "sheets kept"},
				duelRow{"DS12", "the states kept", func(c *duelCase) { c.outStates = c.inOrder(c.states) }, "states cleared"},
				duelRow{"DS13", "an output after the payout", func(c *duelCase) { c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 1000}) }, ""},
			)...)...)
		}

		signConcession := func(c *duelCase, signer party, worldID, program, sid []byte, serial int64) {
			d.concede(t, c, 1+slices.Index(c.order[:], 0), signer, duelConcession(worldID, program, sid, serial))
		}
		sid := func(c *duelCase) []byte { return c.states[0][72:84] }
		d.rows(t, conceded(friendly, o.order, 0), o.rows(
			duelRow{"DK1", "signed by a key not in the sheet", func(c *duelCase) {
				signConcession(c, d.stranger, d.worldID, d.program, sid(c), d.serials[0])
			}, "conceder signed"},
			duelRow{"DK2", "signed by the winner's key for the loser's side", func(c *duelCase) {
				signConcession(c, d.keys[1], d.worldID, d.program, sid(c), d.serials[0])
			}, "conceder signed"},
			duelRow{"DK3", "signed for the other hero's serial", func(c *duelCase) {
				signConcession(c, d.keys[0], d.worldID, d.program, sid(c), d.serials[1])
			}, "conceder signed"},
			duelRow{"DK4", "signed for another session id", func(c *duelCase) {
				signConcession(c, d.keys[0], d.worldID, d.program, flip(sid(c), 11), d.serials[0])
			}, "conceder signed"},
			duelRow{"DK5", "signed for another module program", func(c *duelCase) {
				signConcession(c, d.keys[0], d.worldID, unhex(t, f.Module), sid(c), d.serials[0])
			}, "conceder signed"},
			duelRow{"DK6", "signed for another world", func(c *duelCase) {
				signConcession(c, d.keys[0], flip(d.worldID, 0), d.program, sid(c), d.serials[0])
			}, "conceder signed"},
			duelRow{"DK7", "no hero concedes", func(c *duelCase) { c.args["who"] = vmtest.ScriptInt(t, 0) }, "a hero concedes"},
			duelRow{"DK8", "a third hero concedes", func(c *duelCase) { c.args["who"] = vmtest.ScriptInt(t, 3) }, "a hero concedes"},
			duelRow{"DK9", "a payout without a stake", func(c *duelCase) {
				c.outs = append(c.outs, vmtest.Output{Script: p2tr(d.sheets[1][40:72]), Value: carrier})
			}, "stake paid to the winner"},
		)...)

		band := func(low, high int64) func(*duelCase) {
			return func(c *duelCase) { c.rolls[0] = patch(c.rolls[0], 10, cat(le(low, 4), le(high, 4))...) }
		}
		d.rows(t, forfeited(o.order), o.rows(
			duelRow{"DF1", "the acceptor at the band's low edge", band(rating, rating+100), "acceptor outside the band"},
			duelRow{"DF2", "the acceptor at the band's high edge", band(rating-100, rating), "acceptor outside the band"},
			duelRow{"DF3", "the acceptor one above the band", band(0, rating-1), ""},
			duelRow{"DF4", "the band's low above its high", band(rating+2, rating+1), "band well-formed"},
			duelRow{"DF5", "a non-zero tail byte", func(c *duelCase) { c.rolls[0] = patch(c.rolls[0], 41, 1) }, "band well-formed"},
			duelRow{"DF6", "both rolls at stage one", func(c *duelCase) { c.rolls = pair(f.Friendly.Revealed) }, "rolls at entry"},
			duelRow{"DF7", "the acceptor's roll at stage one", func(c *duelCase) { c.rolls[1] = patch(c.rolls[1], 8, 1) }, "rolls at entry"},
		)...)

		shift := func(by int64) func(*duelCase) {
			return func(c *duelCase) {
				for h := range 2 {
					start := int64(binary.LittleEndian.Uint32(c.states[h][101:]))
					deadline := int64(binary.LittleEndian.Uint32(c.states[h][105:]))
					c.states[h] = patch(c.states[h], 101, cat(le(start+by, 4), le(deadline+by, 4))...)
				}
				c.outStates, c.expiry = c.inOrder(c.states), c.expiry+by
			}
		}
		d.rows(t, revealed(o.order), o.rows(
			duelRow{"DR1", "the acceptor outside the band", band(rating+1, rating+100), "acceptor inside the band"},
			duelRow{"DR2", "the band's low above its high", band(rating+1, rating), "band well-formed"},
			duelRow{"DR3", "a session one second short of MIN_LENGTH", func(c *duelCase) {
				for h := range 2 {
					c.states[h] = patch(c.states[h], 105, le(int64(binary.LittleEndian.Uint32(c.states[h][101:]))+3599, 4)...)
				}
			}, "session long enough"},
			duelRow{"DR4", "a start two seconds earlier, the same round", shift(-2), ""},
			duelRow{"DR5", "a start three seconds earlier, the round before", shift(-3), "Drand.verify("},
			duelRow{"DR6", "a start one second later, the round after", shift(1), "Drand.verify("},
			duelRow{"DR7", "the signature altered", func(c *duelCase) { c.args["sig"] = flip(sig, 63) }, "Drand.verify("},
			duelRow{"DR8", "a stage-one record in", func(c *duelCase) { c.rolls = pair(f.Friendly.Revealed) }, "rolls at entry"},
			duelRow{"DR9", "the records swapped", func(c *duelCase) { c.outRolls[0], c.outRolls[1] = c.outRolls[1], c.outRolls[0] }, "stage-one records"},
			duelRow{"DR10", "no roll packet", func(c *duelCase) { c.outRolls = nil }, "stage-one records"},
			duelRow{"DR11", "a hero's value changed", func(c *duelCase) { c.outs[2].Value-- }, "values kept"},
			duelRow{"DR12", "a sheet changed", func(c *duelCase) { c.outSheets[0] = patch(c.outSheets[0], 8, d.stranger.pub...) }, "records kept"},
			duelRow{"DR13", "a state changed", func(c *duelCase) { c.outStates[1] = flip(c.outStates[1], 8) }, "records kept"},
		)...)
		for i, field := range []struct {
			name string
			at   int
		}{{"serial", 0}, {"stage", 8}, {"role", 9}, {"block", 10}, {"fight state", 35}, {"next round", 40}, {"seed", 41}, {"matchup", 73}, {"zero tail", 95}} {
			d.rows(t, revealed(o.order), o.rows(duelRow{fmt.Sprintf("DR%d", 14+i), fmt.Sprintf("a wrong %s byte in record %d", field.name, i%2+1), func(c *duelCase) {
				c.outRolls[i%2] = flip(c.outRolls[i%2], field.at)
			}, "stage-one records"})...)
		}

		d.rows(t, running("continues", o.order), o.rows(
			duelRow{"DU1", "rolls at entry", func(c *duelCase) { c.rolls = pair(friendly.Rolls) }, "a fight under way"},
			duelRow{"DU2", "the stages differ", func(c *duelCase) { c.rolls[1] = patch(c.rolls[1], 8, 2) }, "records agree"},
			duelRow{"DU3", "the seeds differ", func(c *duelCase) { c.rolls[1] = flip(c.rolls[1], 50) }, "records agree"},
			duelRow{"DU4", "the round numbers differ", func(c *duelCase) { c.rolls[1] = flip(c.rolls[1], 40) }, "records agree"},
			duelRow{"DU5", "writing the stage it read", func(c *duelCase) {
				for i := range c.outRolls {
					c.outRolls[i] = patch(c.outRolls[i], 8, c.rolls[0][8])
				}
			}, "next records"},
			duelRow{"DU6", "a wrong fight state byte", func(c *duelCase) { c.outRolls[0] = flip(c.outRolls[0], 36) }, "next records"},
			duelRow{"DU7", "a wrong round number", func(c *duelCase) { c.outRolls[1] = flip(c.outRolls[1], 40) }, "next records"},
			duelRow{"DU8", "a wrong seed byte", func(c *duelCase) { c.outRolls[1] = flip(c.outRolls[1], 72) }, "next records"},
			duelRow{"DU9", "a wrong block byte", func(c *duelCase) { c.outRolls[0] = flip(c.outRolls[0], 20) }, "next records"},
			duelRow{"DU10", "the records swapped", func(c *duelCase) { c.outRolls[0], c.outRolls[1] = c.outRolls[1], c.outRolls[0] }, "next records"},
			duelRow{"DU11", "settling early", func(c *duelCase) {
				c.outRolls = nil
				d.settle(t, c, f.Runs["continues"].duelSession, 1)
			}, "next records"},
			duelRow{"DU12", "a hero's value changed", func(c *duelCase) { c.outs[1].Value-- }, "values kept"},
			duelRow{"DU13", "a state changed", func(c *duelCase) { c.outStates[0] = flip(c.outStates[0], 8) }, "records kept"},
		)...)
		continuing := func(kind string) func() duelCase {
			return func() duelCase {
				c := d.step(t, "run", f.Runs[kind].duelSession, o.order)
				for _, r := range c.inOrder(c.rolls) {
					c.outRolls = append(c.outRolls, patch(r, 8, r[8]+1))
				}
				return c
			}
		}
		wrongSide := func(kind string) func() duelCase {
			return func() duelCase {
				r := f.Runs[kind]
				c := d.step(t, "run", r.duelSession, o.order)
				d.settle(t, &c, r.duelSession, r.Winner)
				return c
			}
		}
		d.rows(t, continuing("knockout"), o.rows(duelRow{"DU14", "continuing when a side is down", nil, "settled, no roll"})...)
		d.rows(t, continuing("cap"), o.rows(duelRow{"DU15", "continuing at the round cap", nil, "settled, no roll"})...)
		d.rows(t, wrongSide("knockout"), o.rows(duelRow{"DU16", "settling for the side knocked out", nil, "loser at its floor"})...)
		d.rows(t, wrongSide("cap"), o.rows(duelRow{"DU17", "settling for the side the decision loses", nil, "loser at its floor"})...)
		d.rows(t, wrongSide("tie"), o.rows(duelRow{"DU18", "settling a tie for the acceptor", nil, "loser at its floor"})...)

		lifted := func(by int64) func(*duelCase) {
			return func(c *duelCase) {
				c.bound = c.clock + maxSession + heroRenewWindow + by
				c.expiry = c.bound + 3_600
			}
		}
		for _, base := range []struct {
			fn    string
			start func() duelCase
		}{{"concede", conceded(f.Runs["continues"].duelSession, o.order, 0)}, {"run", running("continues", o.order)}, {"settle", running("knockout", o.order)}} {
			d.rows(t, base.start, duelTagged(base.fn, o.rows(
				duelRow{"DB1", "past the entry, the heroes' carried bound at the Duel coin's expiry", func(c *duelCase) { c.bound = c.expiry }, ""},
				duelRow{"DB2", "the carried bound one second short of the Duel coin's expiry", func(c *duelCase) { c.bound = c.expiry - 1 }, "pool coin left long enough"},
				duelRow{"DB3", "the carried bound one second past MAX_SESSION and the renewal window from the clock, the Duel coin living longer", lifted(1), ""},
				duelRow{"DB4", "the carried bound exactly MAX_SESSION and the renewal window from the clock, the Duel coin living longer", lifted(0), "pool coin left long enough"},
			)...)...)
		}
		for _, base := range []struct {
			fn    string
			start func() duelCase
		}{{"reveal", revealed(o.order)}, {"run", running("continues", o.order)}} {
			d.rows(t, base.start, duelTagged(base.fn, o.rows(
				duelRow{"DB5", "the bound carried one second long", func(c *duelCase) { c.carryBy = 1 }, "bound carried"},
				duelRow{"DB6", "the bound carried one second short", func(c *duelCase) { c.carryBy = -1 }, "bound carried"},
				duelRow{"DB7", "a Duel coin outliving the heroes' bound, which is what is carried", func(c *duelCase) { c.expiry = entryBound(c.states[0]) + 1 }, ""},
			)...)...)
		}
		for _, base := range []struct {
			fn    string
			start func() duelCase
		}{{"concede", conceded(friendly, o.order, 0)}, {"reveal", revealed(o.order)}} {
			d.rows(t, base.start, duelTagged(base.fn, o.rows(
				duelRow{"DB8", "at entry, the entry transaction holding a bound of one second, which is not read", func(c *duelCase) { c.bound = 1 }, ""},
			)...)...)
		}
	}

	doomed := patch(patch(unhex(t, friendly.States[0]), 40, d.program...), 100, 1)
	d.runHero(t, func() heroCase {
		return heroCase{
			fn: "abort", serial: d.serials[0], tree: d.serials[0], assets: d.heroCoin(d.serials[0]),
			clock: int64(binary.LittleEndian.Uint32(doomed[105:])), expiry: int64(binary.LittleEndian.Uint32(doomed[105:])) + 86_016,
			witness: map[string][]byte{"slot": vmtest.ScriptInt(t, 0)},
			sheets:  [][]byte{d.sheets[0]}, states: [][]byte{doomed},
			outs:      []vmtest.Output{d.heroOutput(t, d.serials[0], heroValue)},
			outSheets: [][]byte{d.sheets[0]}, outStates: [][]byte{unhex(t, friendly.Cleared[0])},
		}
	}, []heroRow{
		{"DD1", "a death-flag duel session voids through the kernel's abort at its deadline", nil, "", nil},
		{"DD2", "that abort one second before the deadline", func(c *heroCase) { c.clock-- }, "deadline passed or renewal due", nil},
	})

	d.signed(t, func() signedCase {
		return signedCase{
			inst: d.inst, art: d.art, fn: "renew", value: carrier, witness: map[string][]byte{"sig": {}}, signer: d.publisher.priv,
			proof: true, message: register, clock: now, expiry: now + 3600,
			outs: []vmtest.Output{{Script: d.inst.PkScript, Value: carrier}},
		}
	},
		signedRow{"DN1", "the publisher's signature in a register proof", nil, "", nil},
		signedRow{"DN2", "another key", func(c *signedCase) { c.signer = d.stranger.priv }, "publisher", nil},
		signedRow{"DN3", "outside a proof", func(c *signedCase) { c.proof, c.message = false, "" }, "requireRenewal(poolWindow);", nil},
		signedRow{"DN4", "one second before the pool window", func(c *signedCase) { c.clock = c.expiry - f.PoolWindow - 1 }, "requireRenewal(poolWindow);", nil},
		signedRow{"DN5", "at the pool window", func(c *signedCase) { c.clock = c.expiry - f.PoolWindow }, "", nil},
	)
	d.signed(t, func() signedCase {
		return signedCase{
			inst: d.inst, art: d.art, fn: "pending", value: carrier, proof: true, message: pending, clock: now,
			outs: []vmtest.Output{{Script: d.inst.PkScript, Value: carrier}},
		}
	},
		signedRow{"DP1", "get-pending-tx", nil, "", nil},
		signedRow{"DP2", "register", func(c *signedCase) { c.message = register }, "pending only", nil},
		signedRow{"DP3", "no proof", func(c *signedCase) { c.proof, c.message = false, "" }, "pending only", nil},
	)

	t.Run("every require refuses in some row", func(t *testing.T) {
		if d.ran < d.total {
			t.Skipf("%d of %d rows ran", d.ran, d.total)
		}
		for _, fn := range d.art.Functions {
			refused := map[string]bool{}
			for _, site := range d.art.Statements(fn.Name) {
				refused[site.Message] = refused[site.Message] || fired[fmt.Sprintf("Duel.%s#%d", fn.Name, site.Index)]
			}
			for message, ok := range refused {
				if message != "" && !ok {
					t.Errorf("no row refuses Duel.%s at %q", fn.Name, message)
				}
			}
		}
	})
}
