package vm

import (
	"encoding/binary"
	"maps"
	"slices"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/btcsuite/btcd/psbt/v2"
)

// lives runs the module coin at expiry pool and the heroes at expiry hero, as the operator runs each input at its own.
func (w *world) lives(t *testing.T, id string, ptx *psbt.Packet, clock int64, message string, pool int64, module verdict, hero int64, heroes ...verdict) {
	t.Run(id, func(t *testing.T) {
		w.check(t, id, ptx, clock, pool, message, module)
		w.check(t, id, ptx, clock, hero, message, heroes...)
	})
}

func shifted(states *[2][]byte, by int64) {
	for h := range 2 {
		start := int64(binary.LittleEndian.Uint32(states[h][101:]))
		deadline := int64(binary.LittleEndian.Uint32(states[h][105:]))
		states[h] = patch(states[h], 101, cat(le(start+by, 4), le(deadline+by, 4))...)
	}
}

// carriedBy returns the heroes' roll packet, the packet 75 their creating transaction holds and the bound the module
// holds them to: past the entry the one carried, which defaults to the entry's; at the entry the entry's, whatever is carried.
func carriedBy(rolls [2][]byte, order [2]int, states [2][]byte, bound int64) ([][]byte, [][]byte, int64) {
	held := entryBound(states[order[0]])
	if rolls[0] == nil {
		return nil, nil, held
	}
	past := rolls[order[0]][8] != 0
	if !past && bound == 0 {
		return rolls[:], nil, held
	}
	if bound == 0 {
		bound = held
	}
	if past {
		held = bound
	}
	return rolls[:], [][]byte{le(bound, 4)}, held
}

func carry(outRolls [][]byte, expiry, held, by int64) [][]byte {
	if outRolls == nil {
		return nil
	}
	return [][]byte{le(min(expiry, held)+by, 4)}
}

func TestDeathMatchPoolLife(t *testing.T) {
	m := loadMatch(t)
	f := m.f
	kinds := slices.Sorted(maps.Keys(f.Burials))
	pair := func(records []string) [2][]byte { return [2][]byte{unhex(t, records[0]), unhex(t, records[1])} }
	T, L, R := f.T, f.Length, int64(heroRenewWindow)
	fresh, otherLife := T+86_400, T+L+maxSession+R
	lives := func(id string, c matchCase, pool, hero int64, want string, heroes ...string) {
		var vs []verdict
		for i, h := range c.order {
			if heroes != nil {
				vs = append(vs, verdict{m.heroTree(t, m.serials[h]), c.fns[h], 1 + i, heroes[h], nil})
			}
		}
		c.expiry = pool
		m.lives(t, id, m.build(t, c), c.clock, c.message, pool, verdict{m.inst, c.fn, c.matchAt, want, nil}, hero, vs...)
	}

	ks := m.world.f.Sessions
	bound := ks.T + ks.Terms.Length + maxSession + R
	m.runHero(t, func() heroCase {
		c := m.engagement(t)
		c.expiry = bound
		return c
	}, []heroRow{{"PD0a", "engage takes a lead living exactly its deadline plus MAX_SESSION plus the renewal window", nil, "", nil}})
	m.runHero(t, func() heroCase {
		c := m.engagement(t)
		c.lead = []vmtest.Input{{Instance: m.heroTree(t, c.serial), Function: c.fn,
			Witness: m.heroArt.Witness(t, c.fn, c.witness), Value: heroValue, Assets: c.assets, Packets: packets(c.sheets, c.states, nil)}}
		b := num(t, ks.Pair.Serial)
		c.fn, c.serial, c.tree, c.assets, c.witness, c.extra = "follow", b, b, c.extra[0].Assets, nil, nil
		c.sheets, c.states = [][]byte{unhex(t, ks.Pair.Idle.Sheet)}, [][]byte{unhex(t, ks.Pair.Idle.State)}
		c.expiry = bound
		return c
	}, []heroRow{{"PD0b", "follow takes an acceptor living exactly the same bound", nil, "", nil}})

	early := m.step(t, "forfeit", f.Forfeit, [2]int{0, 1})
	m.settle(t, &early, f.Forfeit, 1)
	shifted(&early.states, -1800)
	early.clock = T + 300
	earlyLife := T + L - 1800 + maxSession + R
	lives("PD1 a match ending 30 min before another, its heroes at the least life engage allows, steps the fresh pool coin: accepted",
		early, fresh, earlyLife, "", "", "")

	b := f.Burials[kinds[0]]
	other := m.buried(t, b, [2]int{0, 1})
	other.clock = T + 600
	lives("PD2 the other match's decided burial on that pool coin, now at the earlier heroes' life: accepted", other, earlyLife, otherLife, "", "", "")
	lives("PD3 the same burial on the fresh pool coin: accepted", other, fresh, otherLife, "", "", "")

	lost := 1 - b.Winner
	state := patch(unhex(t, b.States[lost]), 40, m.program...)
	m.runHero(t, func() heroCase {
		return heroCase{
			fn: "abort", serial: m.serials[lost], tree: m.serials[lost], assets: m.heroCoin(m.serials[lost]),
			clock: T + L, expiry: otherLife, witness: map[string][]byte{"slot": vmtest.ScriptInt(t, 0)},
			sheets: [][]byte{m.sheets[lost]}, states: [][]byte{state},
			outs:      []vmtest.Output{m.heroOutput(t, m.serials[lost], heroValue)},
			outSheets: [][]byte{m.sheets[lost]}, outStates: [][]byte{unhex(t, b.Cleared[lost])},
		}
	}, []heroRow{{"PD4", "at its deadline an unburied loser aborts: alive, its whole value with the stake kept", nil, "", nil}})

	short := T + L - 1800 + R
	run := m.step(t, "run", b.matchSession, [2]int{0, 1})
	run.rolls, run.outRolls = pair(b.Revealed), run.inOrder(pair(b.First))
	shifted(&run.states, -1800)
	run.outStates, run.clock = run.inOrder(run.states), T+300
	lives("PD5 the earlier match's run led by a pool coin living only its deadline plus the renewal window: accepted, its heroes now expire with that coin and carry its life",
		run, short, earlyLife, "", "", "")
	earlyBurial := m.buried(t, b, [2]int{0, 1})
	shifted(&earlyBurial.states, -1800)
	earlyBurial.clock, earlyBurial.bound = T+400, short
	lives("PD6 the earlier match's burial on the fresh pool coin, its heroes carrying that short life: refused", earlyBurial, fresh, short, "pool coin left long enough")
	lives("PD7 the other match's burial on a pool coin living only the earlier match's deadline plus the renewal window: refused",
		other, short, otherLife, "session ends before the renewal window")

	quick := m.step(t, "forfeit", f.Forfeit, [2]int{0, 1})
	m.settle(t, &quick, f.Forfeit, 1)
	quick.clock = T + 300
	shifted(&quick.states, quick.clock+1-(T+L))
	least := quick.clock + 1 + maxSession + R
	lives("PD8 a match ending a second after the clock, its heroes at the least life engage allows, steps the fresh pool coin: accepted, the least life a step leaves it",
		quick, fresh, least, "", "", "")
	lives("PD9 the other match's decided burial on that pool coin: accepted", other, least, otherLife, "", "", "")
	before := m.step(t, "run", b.matchSession, [2]int{0, 1})
	before.rolls, before.outRolls, before.clock = pair(b.Before), before.inOrder(pair(b.Decided)), T+600
	lives("PD10 the other match's deciding run on that pool coin: accepted, its heroes now expire with it and carry its life", before, least, otherLife, "", "", "")
	late := m.buried(t, b, [2]int{0, 1})
	late.clock, late.bound = least-maxSession-R+60, least
	lives("PD11 the other match's burial on that run's own continuation, a minute after its life came within MAX_SESSION and the renewal window: accepted",
		late, least, least, "", "", "")
	lives("PD12 the same burial on the fresh pool coin: refused", late, fresh, least, "pool coin left long enough")
}

func TestDuelPoolLife(t *testing.T) {
	d := loadDuel(t)
	f := d.f
	T, L, R := f.T, f.Length, int64(heroRenewWindow)
	lives := func(id string, c duelCase, pool, hero int64, want string) {
		var vs []verdict
		for i, h := range c.order {
			if want == "" {
				vs = append(vs, verdict{d.heroTree(t, d.serials[h]), "obey", 1 + i, "", nil})
			}
		}
		c.expiry = pool
		d.lives(t, id, d.build(t, c), c.clock, c.message, pool, verdict{d.inst, c.fn, c.duelAt, want, nil}, hero, vs...)
	}
	early := d.step(t, "forfeit", f.Forfeit, [2]int{0, 1})
	d.settle(t, &early, f.Forfeit, 1)
	shifted(&early.states, -1800)
	early.clock = T + 300
	earlyLife := T + L - 1800 + maxSession + R
	lives("DL1 a duel ending 30 min before another, its heroes at the least life engage allows, steps the fresh pool coin: accepted", early, T+86_400, earlyLife, "")
	r := f.Runs["knockout"]
	other := d.step(t, "run", r.duelSession, [2]int{0, 1})
	d.settle(t, &other, r.duelSession, 1-r.Winner)
	other.clock = T + 600
	otherLife := T + L + maxSession + R
	lives("DL2 the other duel's settling run on that pool coin, now at the earlier heroes' life: accepted", other, earlyLife, otherLife, "")

	short := T + L - 1800 + R
	cont := f.Runs["continues"]
	run := d.step(t, "run", cont.duelSession, [2]int{0, 1})
	run.outRolls = run.inOrder([2][]byte{unhex(t, cont.Next[0]), unhex(t, cont.Next[1])})
	shifted(&run.states, -1800)
	run.outStates, run.clock = run.inOrder(run.states), T+300
	lives("DL3 the earlier duel's continuing run led by a pool coin living only its deadline plus the renewal window: accepted, its heroes now expire with that coin and carry its life",
		run, short, earlyLife, "")
	earlySettles := d.step(t, "run", r.duelSession, [2]int{0, 1})
	d.settle(t, &earlySettles, r.duelSession, 1-r.Winner)
	shifted(&earlySettles.states, -1800)
	earlySettles.clock, earlySettles.bound = T+400, short
	lives("DL4 the earlier duel's settling run on the fresh pool coin, its heroes carrying that short life: refused", earlySettles, T+86_400, short, "pool coin left long enough")
	lives("DL5 the other duel's settling run on a pool coin living only the earlier duel's deadline plus the renewal window: refused",
		other, short, otherLife, "session ends before the renewal window")
}

func TestWildsStockLife(t *testing.T) {
	s := loadWilds(t)
	f := s.f
	R := int64(heroRenewWindow)
	lives := func(id string, c huntCase, stock, hero int64) {
		ptx, stockVin, heroVin := s.build(t, c)
		s.w.lives(t, id, ptx, c.clock, c.message, stock, verdict{s.inst, "hunt", stockVin, "", nil}, hero, verdict{s.w.heroTree(t, s.serial), "obey", heroVin, "", nil})
	}
	soonDeadline := f.Start + 61
	soon := s.start(t, f.Won)
	soon.state = patch(soon.state, 105, le(soonDeadline, 4)...)
	soonLife := soonDeadline + maxSession + R
	lives("WL1 a hunt ending a second after the clock, its hero at the least life enter allows, steps the fresh stock coin: accepted", soon, soon.clock+healthy, soonLife)
	lives("WL2 another hunt on that stock coin, now at that hero's life: accepted", s.start(t, f.Won), soonLife, f.Start+f.Length+maxSession+R)
}
