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

func TestDeathMatchPoolLife(t *testing.T) {
	m := loadMatch(t)
	f := m.f
	kinds := slices.Sorted(maps.Keys(f.Burials))
	pair := func(records []string) [2][]byte { return [2][]byte{unhex(t, records[0]), unhex(t, records[1])} }
	T, L, R := f.T, f.Length, int64(heroRenewWindow)
	fresh, victimLife := T+86_400, T+L+maxSession+R
	lives := func(id string, c matchCase, pool, hero int64, want string, heroes ...string) {
		var vs []verdict
		for i, h := range c.order {
			if heroes != nil {
				vs = append(vs, verdict{m.heroTree(t, m.serials[h]), c.fns[h], 1 + i, heroes[h], nil})
			}
		}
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

	sham := m.step(t, "forfeit", f.Forfeit, [2]int{0, 1})
	m.settle(t, &sham, f.Forfeit, 1)
	shifted(&sham.states, -1800)
	sham.clock = T + 300
	shamLife := T + L - 1800 + maxSession + R
	lives("PD1 a sham match ending 30 min before the victim's, its heroes at the least life engage allows, steps the fresh pool coin: accepted",
		sham, fresh, shamLife, "", "", "")

	b := f.Burials[kinds[0]]
	victim := m.buried(t, b, [2]int{0, 1})
	victim.clock = T + 600
	lives("PD2 the victim's decided burial on that pool coin, now at the sham heroes' life: accepted", victim, shamLife, victimLife, "", "", "")
	lives("PD3 the same burial on an undragged pool coin: accepted", victim, fresh, victimLife, "", "", "")

	lost := 1 - b.Winner
	state := patch(unhex(t, b.States[lost]), 40, m.program...)
	m.runHero(t, func() heroCase {
		return heroCase{
			fn: "abort", serial: m.serials[lost], tree: m.serials[lost], assets: m.heroCoin(m.serials[lost]),
			clock: T + L, expiry: victimLife, witness: map[string][]byte{"slot": vmtest.ScriptInt(t, 0)},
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
	lives("PD5 the sham's run led by a pool coin living only the sham's deadline plus the renewal window: accepted, its heroes now expire with that coin",
		run, short, shamLife, "", "", "")
	shamBurial := m.buried(t, b, [2]int{0, 1})
	shifted(&shamBurial.states, -1800)
	shamBurial.clock = T + 400
	lives("PD6 the sham's burial on the fresh pool coin, its heroes at that short life: accepted", shamBurial, fresh, short, "", "", "")
	lives("PD7 the victim's decided burial on the pool coin PD6 shortened: refused, a two-step path MAX_SESSION leaves open",
		victim, short, victimLife, "session ends before the renewal window")
}

func TestDuelPoolLife(t *testing.T) {
	d := loadDuel(t)
	f := d.f
	T, L, R := f.T, f.Length, int64(heroRenewWindow)
	lives := func(id string, c duelCase, pool, hero int64) {
		var vs []verdict
		for i, h := range c.order {
			vs = append(vs, verdict{d.heroTree(t, d.serials[h]), "obey", 1 + i, "", nil})
		}
		d.lives(t, id, d.build(t, c), c.clock, c.message, pool, verdict{d.inst, c.fn, c.duelAt, "", nil}, hero, vs...)
	}
	sham := d.step(t, "forfeit", f.Forfeit, [2]int{0, 1})
	d.settle(t, &sham, f.Forfeit, 1)
	shifted(&sham.states, -1800)
	sham.clock = T + 300
	shamLife := T + L - 1800 + maxSession + R
	lives("DL1 a sham duel ending 30 min before another, its heroes at the least life engage allows, steps the fresh pool coin: accepted", sham, T+86_400, shamLife)
	r := f.Runs["knockout"]
	victim := d.step(t, "run", r.duelSession, [2]int{0, 1})
	d.settle(t, &victim, r.duelSession, 1-r.Winner)
	victim.clock = T + 600
	lives("DL2 the other duel's settling run on that pool coin, now at the sham heroes' life: accepted", victim, shamLife, T+L+maxSession+R)
}

func TestWildsStockLife(t *testing.T) {
	s := loadWilds(t)
	f := s.f
	R := int64(heroRenewWindow)
	lives := func(id string, c huntCase, stock, hero int64) {
		ptx, stockVin, heroVin := s.build(t, c)
		s.w.lives(t, id, ptx, c.clock, c.message, stock, verdict{s.inst, "hunt", stockVin, "", nil}, hero, verdict{s.w.heroTree(t, s.serial), "obey", heroVin, "", nil})
	}
	shamDeadline := f.Start + 61
	sham := s.start(t, f.Won)
	sham.state = patch(sham.state, 105, le(shamDeadline, 4)...)
	shamLife := shamDeadline + maxSession + R
	lives("WL1 a sham hunt ending a second after the clock, its hero at the least life enter allows, steps the fresh stock coin: accepted", sham, sham.clock+healthy, shamLife)
	lives("WL2 another hunt on that stock coin, now at the sham hero's life: accepted", s.start(t, f.Won), shamLife, f.Start+f.Length+maxSession+R)
}
