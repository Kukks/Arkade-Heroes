package vm

import (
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

type matchSession struct {
	Stake                  int64
	States, Cleared, Rolls []string
}

type matchBurial struct {
	matchSession
	Winner, Rounds, Changed          int
	Revealed, First, Before, Decided []string
	Absorbed, Bounded                string
}

type matchFixture struct {
	Module                                    string
	T, Length, Value, RenewWindow, PoolWindow int64
	RoundCap                                  int64
	Signature                                 string
	Heroes                                    []struct{ Serial, Sheet string }
	AcceptorRating                            int64
	Reveal                                    struct {
		matchSession
		Revealed []string
	}
	Forfeit  matchSession
	Burials  map[string]matchBurial
	Friendly struct {
		matchSession
		Kind string
	}
	Gear struct {
		Revealed map[string][]string
		Burial   matchBurial
	}
}

type match struct {
	*world
	f          matchFixture
	art        *vmtest.Artifact
	inst       *vmtest.Instance
	program    []byte
	serials    [2]int64
	sheets     [2][]byte
	total, ran int
}

// matchCase is one DeathMatch step; heroes are 0 (the challenger) and 1 (the acceptor), order puts them at inputs 1 and 2.
type matchCase struct {
	fn                             string
	args                           map[string][]byte
	order                          [2]int
	fns                            [2]string
	assets                         [2][]vmtest.Asset
	sheets, states, rolls          [2][]byte
	outs                           []vmtest.Output
	outSheets, outStates, outRolls [][]byte
	matchAt                        int
	extra                          []vmtest.Input
	proof                          bool
	message                        string
	clock, expiry                  int64
	bound, carryBy                 int64
}

// matchRow wants the DeathMatch verdict; heroes, if set, wants each hero's verdict too, by hero.
type matchRow struct {
	id, name string
	mutate   func(*matchCase)
	want     string
	heroes   []string
}

func loadMatch(t *testing.T) *match {
	w := load(t)
	m := &match{world: w}
	raw, err := os.ReadFile("testdata/death-match.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &m.f); err != nil {
		t.Fatal(err)
	}
	if m.f.RenewWindow != heroRenewWindow || m.f.Value != heroValue {
		t.Fatal("death match fixture disagrees with the kernel fixture")
	}
	for h, hero := range m.f.Heroes {
		m.serials[h], m.sheets[h] = num(t, hero.Serial), unhex(t, hero.Sheet)
	}
	m.art = vmtest.Compile(t, "../../contracts/modules/death_match.ark")
	values := map[string][]byte{
		"publisher":     w.publisher.pub,
		"beaconGenesis": vmtest.ScriptInt(t, w.f.Beacon.Genesis), "beaconPeriod": vmtest.ScriptInt(t, w.f.Beacon.Period),
		"renewWindow": vmtest.ScriptInt(t, heroRenewWindow), "poolWindow": vmtest.ScriptInt(t, m.f.PoolWindow),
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
	m.inst = vmtest.Tree(t, m.art, values, w.server, w.emu.PubKey())
	m.program = m.inst.PkScript[2:]
	return m
}

func (c *matchCase) inOrder(records [2][]byte) [][]byte {
	return [][]byte{records[c.order[0]], records[c.order[1]]}
}

func (c *matchCase) out(hero int) *vmtest.Output { return &c.outs[1+slices.Index(c.order[:], hero)] }

func (m *match) step(t *testing.T, fn string, s matchSession, order [2]int) matchCase {
	c := matchCase{
		fn: fn, args: map[string][]byte{}, order: order, fns: [2]string{"obey", "obey"}, sheets: m.sheets,
		clock: m.f.T + 60, expiry: m.f.T + m.f.Length + heroRenewWindow,
		outs: []vmtest.Output{{Script: m.inst.PkScript, Value: carrier}},
	}
	for h := range 2 {
		c.assets[h] = m.heroCoin(m.serials[h])
		c.states[h] = patch(unhex(t, s.States[h]), 40, m.program...)
		c.rolls[h] = unhex(t, s.Rolls[h])
	}
	for _, h := range order {
		c.outs = append(c.outs, m.heroOutput(t, m.serials[h], heroValue))
	}
	c.outSheets, c.outStates = c.inOrder(c.sheets), c.inOrder(c.states)
	return c
}

func (m *match) settle(t *testing.T, c *matchCase, s matchSession, loser int) {
	c.out(loser).Value = heroValue - s.Stake
	c.outStates = c.inOrder([2][]byte{unhex(t, s.Cleared[0]), unhex(t, s.Cleared[1])})
	if s.Stake > 0 {
		c.outs = append(c.outs, vmtest.Output{Script: p2tr(m.sheets[1-loser][40:72]), Value: s.Stake})
	}
}

// buried is b's burial: the loser paid its floor at its owner's program, the winner absorbed and idle.
func (m *match) buried(t *testing.T, b matchBurial, order [2]int) matchCase {
	c := m.step(t, "bury", b.matchSession, order)
	won, lost := b.Winner, 1-b.Winner
	c.rolls = [2][]byte{unhex(t, b.Decided[0]), unhex(t, b.Decided[1])}
	c.fns[won], c.fns[lost] = "obeyAbsorb", "obeyDeath"
	*c.out(lost) = vmtest.Output{Script: p2tr(m.sheets[lost][40:72]), Value: heroValue - b.Stake}
	if b.Stake > 0 {
		c.outs = append(c.outs, vmtest.Output{Script: p2tr(m.sheets[won][40:72]), Value: b.Stake})
	}
	c.outSheets, c.outStates = [][]byte{unhex(t, b.Absorbed)}, [][]byte{unhex(t, b.Cleared[won])}
	return c
}

func (m *match) build(t *testing.T, c matchCase) *psbt.Packet {
	args := map[string][]byte{"slot1": vmtest.ScriptInt(t, int64(c.order[0])), "slot2": vmtest.ScriptInt(t, int64(c.order[1]))}
	maps.Copy(args, c.args)
	rolls, bound, held := carriedBy(c.rolls, c.order, c.states, c.bound)
	creating := packets(c.sheets[:], c.states[:], rolls, bound...)
	var inputs []vmtest.Input
	for i, h := range c.order {
		inputs = append(inputs, vmtest.Input{
			Instance: m.heroTree(t, m.serials[h]), Function: c.fns[h], Value: heroValue, Assets: c.assets[h], Packets: creating,
			Witness: m.heroArt.Witness(t, c.fns[h], map[string][]byte{
				"partnerIndex": vmtest.ScriptInt(t, int64(2-i)), "slot": vmtest.ScriptInt(t, int64(h)), "partnerSlot": vmtest.ScriptInt(t, int64(1-h)),
			}),
		})
	}
	lead := vmtest.Input{Instance: m.inst, Function: c.fn, Value: carrier, Witness: m.art.Witness(t, c.fn, args)}
	inputs = append(slices.Insert(inputs, c.matchAt, lead), c.extra...)
	return vmtest.Tx{Proof: c.proof, Inputs: inputs, Outputs: c.outs, Packets: packets(c.outSheets, c.outStates, c.outRolls, carry(c.outRolls, c.expiry, held, c.carryBy)...)}.Build(t)
}

func (m *match) rows(t *testing.T, start func() matchCase, rows ...matchRow) {
	for _, r := range rows {
		m.total++
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			m.ran++
			c := start()
			if r.mutate != nil {
				r.mutate(&c)
			}
			vin := c.matchAt
			if c.proof {
				vin++
			}
			verdicts := []verdict{{m.inst, c.fn, vin, r.want, nil}}
			for i, h := range c.order {
				if r.heroes != nil || r.want == "" {
					want := ""
					if r.heroes != nil {
						want = r.heroes[h]
					}
					verdicts = append(verdicts, verdict{m.heroTree(t, m.serials[h]), c.fns[h], vin + 1 + i, want, nil})
				}
			}
			m.check(t, r.id, m.build(t, c), c.clock, c.expiry, c.message, verdicts...)
		})
	}
}

func (m *match) signed(t *testing.T, start func() signedCase, rows ...signedRow) {
	for i := range rows {
		mutate := rows[i].mutate
		rows[i].mutate = func(c *signedCase) {
			m.ran++
			if mutate != nil {
				mutate(c)
			}
		}
	}
	m.total += len(rows)
	m.runSigned(t, start, rows)
}

func matchTagged(tag string, rows ...matchRow) []matchRow {
	out := slices.Clone(rows)
	for i := range out {
		out[i].id += "." + tag
	}
	return out
}

func (o duelInputOrder) matchRows(rows ...matchRow) []matchRow {
	out := slices.Clone(rows)
	for i := range out {
		out[i].id, out[i].name = out[i].id+o.suffix, out[i].name+", "+o.tag
	}
	return out
}

func TestDeathMatch(t *testing.T) {
	m := loadMatch(t)
	f := m.f
	for fn, script := range m.inst.Scripts {
		t.Logf("SIZE DeathMatch.%s %d bytes", fn, len(script))
	}
	pair := func(records []string) [2][]byte { return [2][]byte{unhex(t, records[0]), unhex(t, records[1])} }
	sig, rating := unhex(t, f.Signature), f.AcceptorRating
	kinds := slices.Sorted(maps.Keys(f.Burials))
	if len(kinds) != 4 {
		t.Fatalf("the fixture holds %d burials, want 4", len(kinds))
	}
	for _, kind := range kinds {
		if b := f.Burials[kind]; (b.Rounds < int(f.RoundCap)) != (kind[:8] == "knockout") || (b.Changed > 0) != (kind[len(kind)-7:] == "absorbs") {
			t.Fatalf("burial %s: %d rounds, %d loci changed", kind, b.Rounds, b.Changed)
		}
	}

	forfeited := func(order [2]int) func() matchCase {
		return func() matchCase {
			c := m.step(t, "forfeit", f.Forfeit, order)
			m.settle(t, &c, f.Forfeit, 1)
			return c
		}
	}
	revealed := func(order [2]int) func() matchCase {
		return func() matchCase {
			c := m.step(t, "reveal", f.Reveal.matchSession, order)
			c.args["sig"], c.outRolls = sig, c.inOrder(pair(f.Reveal.Revealed))
			return c
		}
	}
	running := func(b matchBurial, from, to []string, order [2]int) func() matchCase {
		return func() matchCase {
			c := m.step(t, "run", b.matchSession, order)
			c.rolls, c.outRolls = pair(from), c.inOrder(pair(to))
			return c
		}
	}
	burying := func(b matchBurial, order [2]int) func() matchCase {
		return func() matchCase { return m.buried(t, b, order) }
	}
	sixBags := func(c *matchCase) {
		for h := range 2 {
			c.assets[h] = m.heroCoin(m.serials[h], m.bags(6)...)
			c.out(h).Assets = append(slices.Clone(c.out(h).Assets), m.bags(6)...)
		}
	}
	sevenBags := func(input int) func(*matchCase) {
		return func(c *matchCase) {
			h := c.order[input]
			c.assets[h] = m.heroCoin(m.serials[h], m.bags(7)...)
			c.out(h).Assets = m.heroCoin(m.serials[h], m.bags(7)...)
		}
	}
	friendly := f.Burials[f.Friendly.Kind]
	friendly.matchSession = f.Friendly.matchSession

	for _, o := range duelOrders {
		m.rows(t, forfeited(o.order), o.matchRows(matchRow{"M1", "the acceptor forfeits outside the band, nobody dies", nil, "", nil})...)
		m.rows(t, revealed(o.order), o.matchRows(
			matchRow{"M2", "reveal writes the stage-one records", nil, "", nil},
			matchRow{"M3", "reveal with six bag kinds on both heroes", sixBags, "", nil},
		)...)
		m.rows(t, burying(friendly, o.order), o.matchRows(matchRow{"M4", "a burial without a stake", nil, "", nil})...)
		for _, kind := range kinds {
			b := f.Burials[kind]
			m.rows(t, running(b, b.Revealed, b.First, o.order), matchTagged(kind, o.matchRows(matchRow{"M5", "run continues from reveal", nil, "", nil})...)...)
			m.rows(t, running(b, b.Before, b.Decided, o.order), matchTagged(kind, o.matchRows(matchRow{"M6", "run writes the deciding records", nil, "", nil})...)...)
			m.rows(t, burying(b, o.order), matchTagged(kind, o.matchRows(
				matchRow{"M7", "bury", nil, "", nil},
				matchRow{"M8", "bury with six bag kinds on both heroes", sixBags, "", nil},
			)...)...)
		}
	}

	for _, o := range duelOrders {
		for _, base := range []struct {
			fn    string
			start func() matchCase
		}{
			{"forfeit", forfeited(o.order)}, {"reveal", revealed(o.order)},
			{"run", running(f.Burials[kinds[0]], f.Burials[kinds[0]].Revealed, f.Burials[kinds[0]].First, o.order)},
			{"bury", burying(f.Burials[kinds[0]], o.order)},
		} {
			second := func(c *matchCase, at int, value ...byte) {
				c.states[c.order[1]] = patch(c.states[c.order[1]], at, value...)
			}
			m.rows(t, base.start, matchTagged(base.fn, o.matchRows(
				matchRow{"MC1", "inside a proof", func(c *matchCase) { c.proof, c.message = true, register }, "not in a proof", nil},
				matchRow{"MC2", "the match coin at input 1", func(c *matchCase) { c.matchAt = 1 }, "match coin leads", nil},
				matchRow{"MC3", "four inputs", func(c *matchCase) { c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}} }, "three inputs", nil},
				matchRow{"MC4", "the match coin's value changed", func(c *matchCase) { c.outs[0].Value++ }, "match coin continues", nil},
				matchRow{"MC5", "the match coin's assets changed", func(c *matchCase) { c.outs[0].Assets = []vmtest.Asset{{ID: m.bag, Amount: 10}} }, "match coin continues", nil},
				matchRow{"MC6", "the match coin's script changed", func(c *matchCase) { c.outs[0].Script = otherScript }, "match coin continues", nil},
				matchRow{"MC7", "the match coin's expiry one second short", func(c *matchCase) { c.expiry-- }, "session ends before the renewal window", nil},
				matchRow{"MC8", "the first hero holds one HERO unit", func(c *matchCase) { c.assets[c.order[0]] = m.heroCoin(1) }, "a hero", nil},
				matchRow{"MC9", "the second hero holds one HERO unit", func(c *matchCase) { c.assets[c.order[1]] = m.heroCoin(1) }, "a hero", nil},
				matchRow{"MC10", "a slot past the records", func(c *matchCase) { c.args["slot1"] = vmtest.ScriptInt(t, 2) }, "slot in range", nil},
				matchRow{"MC11", "a negative slot", func(c *matchCase) { c.args["slot2"] = vmtest.ScriptInt(t, -1) }, "slot in range", nil},
				matchRow{"MC12", "a slot holding the other hero", func(c *matchCase) { c.args["slot2"] = vmtest.ScriptInt(t, int64(c.order[0])) }, "slot holds my record", nil},
				matchRow{"MC13", "a hero idle", func(c *matchCase) { second(c, 31, 1) }, "both in a session", nil},
				matchRow{"MC14", "a hero in another module's session", func(c *matchCase) { second(c, 40, otherScript[2:]...) }, "a session of this module", nil},
				matchRow{"MC15", "heroes from different sessions", func(c *matchCase) { second(c, 83, c.states[c.order[1]][83]^1) }, "one session", nil},
				matchRow{"MC16", "both death flags 0", func(c *matchCase) {
					c.states[0], c.states[1] = patch(c.states[0], 100, 0), patch(c.states[1], 100, 0)
				}, "death signed", nil},
				matchRow{"MC17", "the first hero's death flag 0", func(c *matchCase) {
					c.states[c.order[0]] = patch(c.states[c.order[0]], 100, 0)
				}, "death signed", nil},
				matchRow{"MC18", "the second hero's death flag 0", func(c *matchCase) { second(c, 100, 0) }, "death signed", nil},
			)...)...)
		}

		settleRows := func(l int) []matchRow {
			return []matchRow{
				{"MS1", "the winner one sat below its input", func(c *matchCase) { c.out(1-l).Value-- }, "winner keeps its value", nil},
				{"MS2", "the loser one sat above its floor", func(c *matchCase) { c.out(l).Value++ }, "loser at its floor", nil},
				{"MS3", "the loser one sat below its floor", func(c *matchCase) { c.out(l).Value-- }, "loser at its floor", nil},
				{"MS4", "no payout with a stake", func(c *matchCase) { c.outs = c.outs[:3] }, "stake paid to the winner", nil},
				{"MS5", "the payout one sat short", func(c *matchCase) { c.outs[3].Value-- }, "stake paid to the winner", nil},
				{"MS6", "the payout to another program", func(c *matchCase) { c.outs[3].Script = otherScript }, "stake paid to the winner", nil},
				{"MS7", "the payout to the loser", func(c *matchCase) { c.outs[3].Script = p2tr(m.sheets[l][40:72]) }, "stake paid to the winner", nil},
				{"MS8", "the payout at witness version 0", func(c *matchCase) { c.outs[3].Script = cat([]byte{0, 32}, m.sheets[1-l][40:72]) }, "stake paid to the winner", nil},
				{"MS9", "the payout carries an asset", func(c *matchCase) { c.outs[3].Assets = []vmtest.Asset{{ID: m.bag, Amount: 10}} }, "stake paid to the winner", nil},
				{"MS10", "a roll written", func(c *matchCase) { c.outRolls = c.inOrder(c.rolls) }, "settled, no roll", nil},
				{"MS11", "an output after the payout", func(c *matchCase) { c.outs = append(c.outs, vmtest.Output{Script: otherScript, Value: 1000}) }, "", nil},
			}
		}
		m.rows(t, forfeited(o.order), matchTagged("forfeit", o.matchRows(append(settleRows(1),
			matchRow{"MF1", "a sheet changed", func(c *matchCase) { c.outSheets[1] = patch(c.outSheets[1], 8, m.stranger.pub...) }, "sheets kept", nil},
			matchRow{"MF2", "the states kept", func(c *matchCase) { c.outStates = c.inOrder(c.states) }, "states cleared", nil},
		)...)...)...)

		band := func(low, high int64) func(*matchCase) {
			return func(c *matchCase) { c.rolls[0] = patch(c.rolls[0], 10, cat(le(low, 4), le(high, 4))...) }
		}
		m.rows(t, forfeited(o.order), o.matchRows(
			matchRow{"MF3", "the acceptor at the band's low edge", band(rating, rating+100), "acceptor outside the band", nil},
			matchRow{"MF4", "the acceptor at the band's high edge", band(rating-100, rating), "acceptor outside the band", nil},
			matchRow{"MF5", "the acceptor one above the band", band(0, rating-1), "", nil},
			matchRow{"MF6", "the band's low above its high", band(rating+2, rating+1), "band well-formed", nil},
			matchRow{"MF7", "a non-zero tail byte", func(c *matchCase) { c.rolls[0] = patch(c.rolls[0], 41, 1) }, "band well-formed", nil},
			matchRow{"MF8", "both rolls at stage one", func(c *matchCase) { c.rolls = pair(f.Reveal.Revealed) }, "rolls at entry", nil},
			matchRow{"MF9", "the acceptor's roll at stage one", func(c *matchCase) { c.rolls[1] = patch(c.rolls[1], 8, 1) }, "rolls at entry", nil},
		)...)

		shift := func(by int64) func(*matchCase) {
			return func(c *matchCase) {
				for h := range 2 {
					start := int64(binary.LittleEndian.Uint32(c.states[h][101:]))
					deadline := int64(binary.LittleEndian.Uint32(c.states[h][105:]))
					c.states[h] = patch(c.states[h], 101, cat(le(start+by, 4), le(deadline+by, 4))...)
				}
				c.outStates, c.expiry = c.inOrder(c.states), c.expiry+by
			}
		}
		m.rows(t, revealed(o.order), o.matchRows(
			matchRow{"MR1", "the acceptor outside the band", band(rating+1, rating+100), "acceptor inside the band", nil},
			matchRow{"MR2", "the band's low above its high", band(rating+1, rating), "band well-formed", nil},
			matchRow{"MR3", "a session one second short of MIN_LENGTH", func(c *matchCase) {
				for h := range 2 {
					c.states[h] = patch(c.states[h], 105, le(int64(binary.LittleEndian.Uint32(c.states[h][101:]))+3599, 4)...)
				}
			}, "session long enough", nil},
			matchRow{"MR4", "a start two seconds earlier, the same round", shift(-2), "", nil},
			matchRow{"MR5", "a start three seconds earlier, the round before", shift(-3), "Drand.verify(", nil},
			matchRow{"MR6", "a start one second later, the round after", shift(1), "Drand.verify(", nil},
			matchRow{"MR7", "the signature altered", func(c *matchCase) { c.args["sig"] = flip(sig, 63) }, "Drand.verify(", nil},
			matchRow{"MR8", "a stage-one record in", func(c *matchCase) { c.rolls = pair(f.Reveal.Revealed) }, "rolls at entry", nil},
			matchRow{"MR9", "the records swapped", func(c *matchCase) { c.outRolls[0], c.outRolls[1] = c.outRolls[1], c.outRolls[0] }, "stage-one records", nil},
			matchRow{"MR10", "no roll packet", func(c *matchCase) { c.outRolls = nil }, "stage-one records", nil},
			matchRow{"MR11", "a hero's value changed", func(c *matchCase) { c.outs[2].Value-- }, "values kept", nil},
			matchRow{"MR12", "a sheet changed", func(c *matchCase) { c.outSheets[0] = patch(c.outSheets[0], 8, m.stranger.pub...) }, "records kept", nil},
			matchRow{"MR13", "a state changed", func(c *matchCase) { c.outStates[1] = flip(c.outStates[1], 8) }, "records kept", nil},
			matchRow{"MR14", "seven bag kinds on the first hero", sevenBags(0), "at most six bag kinds each", nil},
			matchRow{"MR15", "seven bag kinds on the second hero", sevenBags(1), "at most six bag kinds each", nil},
		)...)
		for i, field := range []struct {
			name string
			at   int
		}{{"serial", 0}, {"stage", 8}, {"role", 9}, {"block", 10}, {"fight state", 35}, {"next round", 40}, {"seed", 41}, {"matchup", 73}, {"zero tail", 95}} {
			m.rows(t, revealed(o.order), o.matchRows(matchRow{fmt.Sprintf("MR%d", 16+i), fmt.Sprintf("a wrong %s byte in record %d", field.name, i%2+1), func(c *matchCase) {
				c.outRolls[i%2] = flip(c.outRolls[i%2], field.at)
			}, "stage-one records", nil})...)
		}

		cont := f.Burials[kinds[0]]
		m.rows(t, running(cont, cont.Revealed, cont.First, o.order), o.matchRows(
			matchRow{"MU1", "rolls at entry", func(c *matchCase) { c.rolls = pair(cont.Rolls) }, "a fight under way", nil},
			matchRow{"MU2", "the stages differ", func(c *matchCase) { c.rolls[1] = patch(c.rolls[1], 8, 2) }, "records agree", nil},
			matchRow{"MU3", "the seeds differ", func(c *matchCase) { c.rolls[1] = flip(c.rolls[1], 50) }, "records agree", nil},
			matchRow{"MU4", "the round numbers differ", func(c *matchCase) { c.rolls[1] = flip(c.rolls[1], 40) }, "records agree", nil},
			matchRow{"MU5", "writing the stage it read", func(c *matchCase) {
				for i := range c.outRolls {
					c.outRolls[i] = patch(c.outRolls[i], 8, c.rolls[0][8])
				}
			}, "next records", nil},
			matchRow{"MU6", "a wrong fight state byte", func(c *matchCase) { c.outRolls[0] = flip(c.outRolls[0], 36) }, "next records", nil},
			matchRow{"MU7", "a wrong round number", func(c *matchCase) { c.outRolls[1] = flip(c.outRolls[1], 40) }, "next records", nil},
			matchRow{"MU8", "a wrong seed byte", func(c *matchCase) { c.outRolls[1] = flip(c.outRolls[1], 72) }, "next records", nil},
			matchRow{"MU9", "a wrong block byte", func(c *matchCase) { c.outRolls[0] = flip(c.outRolls[0], 20) }, "next records", nil},
			matchRow{"MU10", "the records swapped", func(c *matchCase) { c.outRolls[0], c.outRolls[1] = c.outRolls[1], c.outRolls[0] }, "next records", nil},
			matchRow{"MU11", "settling early", func(c *matchCase) {
				c.outRolls = nil
				m.settle(t, c, cont.matchSession, 1)
			}, "next records", nil},
			matchRow{"MU12", "a hero's value changed", func(c *matchCase) { c.outs[1].Value-- }, "values kept", nil},
			matchRow{"MU13", "a state changed", func(c *matchCase) { c.outStates[0] = flip(c.outStates[0], 8) }, "records kept", nil},
		)...)

		lifted := func(by int64) func(*matchCase) {
			return func(c *matchCase) {
				c.bound = c.clock + maxSession + heroRenewWindow + by
				c.expiry = c.bound + 3_600
			}
		}
		for _, base := range []struct {
			fn    string
			start func() matchCase
		}{{"run", running(cont, cont.Revealed, cont.First, o.order)}, {"bury", burying(cont, o.order)}} {
			m.rows(t, base.start, matchTagged(base.fn, o.matchRows(
				matchRow{"ML1", "the heroes' carried bound at the match coin's expiry", func(c *matchCase) { c.bound = c.expiry }, "", nil},
				matchRow{"ML2", "the carried bound one second short of the match coin's expiry", func(c *matchCase) { c.bound = c.expiry - 1 }, "pool coin left long enough", nil},
				matchRow{"ML3", "the carried bound one second past MAX_SESSION and the renewal window from the clock, the match coin living longer", lifted(1), "", nil},
				matchRow{"ML4", "the carried bound exactly MAX_SESSION and the renewal window from the clock, the match coin living longer", lifted(0), "pool coin left long enough", nil},
			)...)...)
		}
		for _, base := range []struct {
			fn    string
			start func() matchCase
		}{{"reveal", revealed(o.order)}, {"run", running(cont, cont.Revealed, cont.First, o.order)}} {
			m.rows(t, base.start, matchTagged(base.fn, o.matchRows(
				matchRow{"ML5", "the bound carried one second long", func(c *matchCase) { c.carryBy = 1 }, "bound carried", nil},
				matchRow{"ML6", "the bound carried one second short", func(c *matchCase) { c.carryBy = -1 }, "bound carried", nil},
				matchRow{"ML7", "a match coin outliving the heroes' bound, which is what is carried", func(c *matchCase) { c.expiry = entryBound(c.states[0]) + 1 }, "", nil},
			)...)...)
		}
		m.rows(t, revealed(o.order), o.matchRows(
			matchRow{"ML8", "the entry transaction holding a bound of one second, which is not read", func(c *matchCase) { c.bound = 1 }, "", nil},
		)...)

		for _, kind := range kinds {
			b := f.Burials[kind]
			won, lost := b.Winner, 1-b.Winner
			decided := pair(b.Decided)
			onward := [2][]byte{patch(decided[0], 8, decided[0][8]+1), patch(decided[1], 8, decided[1][8]+1)}
			m.rows(t, func() matchCase {
				c := m.step(t, "run", b.matchSession, o.order)
				c.rolls, c.outRolls = decided, c.inOrder(onward)
				return c
			}, matchTagged(kind, o.matchRows(matchRow{"MU14", "run once decided", nil, "fight not decided", nil})...)...)

			unburied := b
			unburied.Winner = lost
			m.rows(t, burying(unburied, o.order), matchTagged(kind, o.matchRows(matchRow{"MB1", "burying the winner", nil, "loser at its floor", nil})...)...)

			m.rows(t, burying(b, o.order), matchTagged(kind, o.matchRows(append(settleRows(lost),
				matchRow{"MB2", "bury at the stage-one records", func(c *matchCase) { c.rolls = pair(b.Revealed) }, "fight decided", nil},
				matchRow{"MB3", "bury one step before the decision", func(c *matchCase) { c.rolls = pair(b.Before) }, "fight decided", nil},
				matchRow{"MB4", "bury at entry", func(c *matchCase) { c.rolls = pair(b.Rolls) }, "a fight under way", nil},
				matchRow{"MB5", "the stages differ", func(c *matchCase) { c.rolls[1] = patch(c.rolls[1], 8, c.rolls[1][8]+1) }, "records agree", nil},
				matchRow{"MB6", "the seeds differ", func(c *matchCase) { c.rolls[1] = flip(c.rolls[1], 50) }, "records agree", nil},
				matchRow{"MB7", "the round numbers differ", func(c *matchCase) { c.rolls[1] = flip(c.rolls[1], 40) }, "records agree", nil},
				matchRow{"MB8", "a genome the kernel's bound allows but the seed did not draw", func(c *matchCase) {
					c.outSheets = [][]byte{unhex(t, b.Bounded)}
				}, "winner's sheet, absorbed", []string{"", ""}},
				matchRow{"MB9", "the loser's sheet written", func(c *matchCase) { c.outSheets = [][]byte{m.sheets[lost]} }, "winner's sheet, absorbed", nil},
				matchRow{"MB10", "both sheets written", func(c *matchCase) { c.outSheets = c.inOrder(c.sheets) }, "winner's sheet, absorbed", nil},
				matchRow{"MB11", "the winner's state kept", func(c *matchCase) { c.outStates = [][]byte{c.states[won]} }, "winner's state cleared", nil},
				matchRow{"MB12", "both states cleared", func(c *matchCase) {
					c.outStates = c.inOrder([2][]byte{unhex(t, b.Cleared[0]), unhex(t, b.Cleared[1])})
				}, "winner's state cleared", nil},
				matchRow{"MB13", "plain obey on the winner", func(c *matchCase) { c.fns[won] = "obey" }, "", heroVerdicts(won, "packet holds exactly n records")},
				matchRow{"MB14", "plain obey on the loser", func(c *matchCase) { c.fns[lost] = "obey" }, "", heroVerdicts(lost, "hero continues")},
			)...)...)...)
			if b.Rounds >= int(f.RoundCap) {
				m.rows(t, burying(b, o.order), matchTagged(kind, o.matchRows(matchRow{"MB15", "the round cap one round short", func(c *matchCase) {
					for h := range 2 {
						c.rolls[h] = patch(c.rolls[h], 40, byte(f.RoundCap-1))
					}
				}, "fight decided", nil})...)...)
			}
		}
	}

	doomed := patch(unhex(t, f.Reveal.States[0]), 40, m.program...)
	deadline := int64(binary.LittleEndian.Uint32(doomed[105:]))
	m.runHero(t, func() heroCase {
		return heroCase{
			fn: "abort", serial: m.serials[0], tree: m.serials[0], assets: m.heroCoin(m.serials[0]),
			clock: deadline, expiry: deadline + 86_016,
			witness: map[string][]byte{"slot": vmtest.ScriptInt(t, 0)},
			sheets:  [][]byte{m.sheets[0]}, states: [][]byte{doomed},
			outs:      []vmtest.Output{m.heroOutput(t, m.serials[0], heroValue)},
			outSheets: [][]byte{m.sheets[0]}, outStates: [][]byte{unhex(t, f.Reveal.Cleared[0])},
		}
	}, []heroRow{
		{"MA1", "an undriven death match voids through the kernel's abort at its deadline, the hero intact", nil, "", nil},
		{"MA2", "that abort one second before the deadline", func(c *heroCase) { c.clock-- }, "deadline passed or renewal due", nil},
	})

	m.signed(t, func() signedCase {
		return signedCase{
			inst: m.inst, art: m.art, fn: "renew", value: carrier, witness: map[string][]byte{"sig": {}}, signer: m.publisher.priv,
			proof: true, message: register, clock: now, expiry: now + 3600,
			outs: []vmtest.Output{{Script: m.inst.PkScript, Value: carrier}},
		}
	},
		signedRow{"MN1", "the publisher's signature in a register proof", nil, "", nil},
		signedRow{"MN2", "another key", func(c *signedCase) { c.signer = m.stranger.priv }, "publisher", nil},
		signedRow{"MN3", "outside a proof", func(c *signedCase) { c.proof, c.message = false, "" }, "requireRenewal(poolWindow);", nil},
		signedRow{"MN4", "one second before the pool window", func(c *signedCase) { c.clock = c.expiry - f.PoolWindow - 1 }, "requireRenewal(poolWindow);", nil},
		signedRow{"MN5", "at the pool window", func(c *signedCase) { c.clock = c.expiry - f.PoolWindow }, "", nil},
	)
	m.signed(t, func() signedCase {
		return signedCase{
			inst: m.inst, art: m.art, fn: "pending", value: carrier, proof: true, message: pending, clock: now,
			outs: []vmtest.Output{{Script: m.inst.PkScript, Value: carrier}},
		}
	},
		signedRow{"MP1", "get-pending-tx", nil, "", nil},
		signedRow{"MP2", "register", func(c *signedCase) { c.message = register }, "pending only", nil},
		signedRow{"MP3", "no proof", func(c *signedCase) { c.proof, c.message = false, "" }, "pending only", nil},
	)

	t.Run("every require refuses in some row", func(t *testing.T) {
		if m.ran < m.total {
			t.Skipf("%d of %d rows ran", m.ran, m.total)
		}
		for _, fn := range m.art.Functions {
			refused := map[string]bool{}
			for _, site := range m.art.Statements(fn.Name) {
				refused[site.Message] = refused[site.Message] || fired[fmt.Sprintf("DeathMatch.%s#%d", fn.Name, site.Index)]
			}
			for message, ok := range refused {
				if message != "" && !ok {
					t.Errorf("no row refuses DeathMatch.%s at %q", fn.Name, message)
				}
			}
		}
	})
}

// heroVerdicts wants refused from hero h and accepted from the other.
func heroVerdicts(h int, refused string) []string {
	out := []string{"", ""}
	out[h] = refused
	return out
}
