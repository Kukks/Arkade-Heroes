package vm

import (
	"crypto/sha256"
	"slices"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/btcsuite/btcd/chainhash/v2"
)

var gearTxid = chainhash.Hash(sha256.Sum256([]byte("vm-table/gear")))

const boots, charm = 3, 4

// gearView is what a gear row changes in a Duel or DeathMatch case; heroes are 0 (the challenger) and 1.
type gearView struct {
	rolls                  *[2][]byte
	assets                 *[2][]vmtest.Asset
	out                    func(int) *vmtest.Output
	outRolls               *[][]byte
	inOrder                func([2][]byte) [][]byte
	states                 *[2][]byte
	clock                  int64
	expiry, bound, carryBy *int64
}

func (c *duelCase) gear() gearView {
	return gearView{&c.rolls, &c.assets, c.out, &c.outRolls, c.inOrder, &c.states, c.clock, &c.expiry, &c.bound, &c.carryBy}
}
func (c *matchCase) gear() gearView {
	return gearView{&c.rolls, &c.assets, c.out, &c.outRolls, c.inOrder, &c.states, c.clock, &c.expiry, &c.bound, &c.carryBy}
}

type gearRow struct {
	id, name string
	mutate   func(gearView)
	want     string
}

// wielding puts one unit of each listed kind on each hero's coin and on its continuation.
func wielding(kinds [2][]uint16) func(gearView) {
	return func(v gearView) {
		for h := range 2 {
			for _, k := range kinds[h] {
				unit := vmtest.Asset{ID: asset.AssetId{Txid: gearTxid, Index: k}, Amount: 1}
				v.assets[h] = append(slices.Clone(v.assets[h]), unit)
				v.out(h).Assets = append(slices.Clone(v.out(h).Assets), unit)
			}
		}
	}
}

func banded(low, high int64) func(gearView) {
	return func(v gearView) { v.rolls[0] = patch(v.rolls[0], 10, cat(le(low, 4), le(high, 4))...) }
}

func both(fs ...func(gearView)) func(gearView) {
	return func(v gearView) {
		for _, f := range fs {
			f(v)
		}
	}
}

// gearRecords are one module's stage-one records keyed by the kinds applied, "challenger,acceptor".
type gearRecords struct {
	t        *testing.T
	revealed map[string][]string
	rating   int64
}

// geared declares a kind in each entry roll, holds the listed kinds, and writes the records `written` names; "" keeps the start's.
func (g gearRecords) geared(declared [2]byte, held [2][]uint16, written string) func(gearView) {
	return func(v gearView) {
		v.rolls[0], v.rolls[1] = patch(v.rolls[0], 18, declared[0]), patch(v.rolls[1], 10, declared[1])
		wielding(held)(v)
		if written != "" {
			r := g.revealed[written]
			*v.outRolls = v.inOrder([2][]byte{unhex(g.t, r[0]), unhex(g.t, r[1])})
		}
	}
}

func (g gearRecords) revealRows(p string) []gearRow {
	none, mine, swapped := [2][]uint16{}, [2][]uint16{{boots}, {charm}}, [2][]uint16{{charm}, {boots}}
	acceptor := g.geared([2]byte{0, charm}, [2][]uint16{nil, {charm}}, "0,4")
	return []gearRow{
		{p + "G1", "the challenger's held item applies", g.geared([2]byte{boots, 0}, [2][]uint16{{boots}, nil}, "3,0"), ""},
		{p + "G2", "the acceptor's held item applies", acceptor, ""},
		{p + "G3", "both held items apply", g.geared([2]byte{boots, charm}, mine, "3,4"), ""},
		{p + "G4", "both held items written bare", g.geared([2]byte{boots, charm}, mine, ""), "stage-one records"},
		{p + "G5", "a hero holding two kinds gets the one it declared", g.geared([2]byte{boots, 0}, [2][]uint16{{boots, charm}, nil}, "3,0"), ""},
		{p + "G6", "items declared and not held change nothing", g.geared([2]byte{boots, charm}, none, ""), ""},
		{p + "G7", "items declared and not held, written equipped", g.geared([2]byte{boots, charm}, none, "3,4"), "stage-one records"},
		{p + "G8", "each item held by the other hero changes nothing", g.geared([2]byte{boots, charm}, swapped, ""), ""},
		{p + "G9", "the challenger's item held by the acceptor, written equipped", g.geared([2]byte{boots, 0}, [2][]uint16{nil, {boots}}, "3,0"), "stage-one records"},
		{p + "G10", "the acceptor's item held by the challenger, written equipped", g.geared([2]byte{0, charm}, [2][]uint16{{charm}, nil}, "0,4"), "stage-one records"},
		{p + "G11", "kind 0 declared with a unit of kind 0 held changes nothing", g.geared([2]byte{0, 0}, [2][]uint16{{0}, {0}}, ""), ""},
		{p + "G12", "kind 5 declared with a unit of kind 5 held changes nothing", g.geared([2]byte{5, 5}, [2][]uint16{{5}, {5}}, ""), ""},
		{p + "GR1", "a held item lifts the acceptor into the band", both(banded(g.rating+2, g.rating+2), acceptor), ""},
		{p + "GR2", "a held item lifts the acceptor out of the band", both(banded(g.rating, g.rating), acceptor), "acceptor inside the band"},
	}
}

func (g gearRecords) forfeitRows(p string) []gearRow {
	r := g.rating
	declares := func(declared [2]byte, held [2][]uint16) func(gearView) { return g.geared(declared, held, "") }
	return []gearRow{
		{p + "GF1", "a held item lifts the acceptor out of the band", both(banded(r, r), declares([2]byte{0, charm}, [2][]uint16{nil, {charm}})), ""},
		{p + "GF2", "a held item lifts the acceptor into the band", both(banded(r+2, r+2), declares([2]byte{0, charm}, [2][]uint16{nil, {charm}})), "acceptor outside the band"},
		{p + "GF3", "the acceptor's item declared and not held", both(banded(r, r), declares([2]byte{0, charm}, [2][]uint16{})), "acceptor outside the band"},
		{p + "GF4", "the acceptor's item held by the challenger", both(banded(r, r), declares([2]byte{0, charm}, [2][]uint16{{charm}, nil})), "acceptor outside the band"},
		{p + "GF5", "the challenger's own held item", both(banded(r, r), declares([2]byte{boots, 0}, [2][]uint16{{boots}, nil})), "acceptor outside the band"},
		{p + "GF6", "a non-zero byte after the item", func(v gearView) { v.rolls[0] = patch(v.rolls[0], 19, 1) }, "band well-formed"},
	}
}

// lifeRows are a geared reveal and a continuing run from equipped records whose packet 75 is the heroes' bound, not the module coin's expiry.
func (g gearRecords) lifeRows(p string) (reveal, run []gearRow) {
	applied := g.geared([2]byte{boots, charm}, [2][]uint16{{boots}, {charm}}, "3,4")
	outliving := func(v gearView) { *v.expiry = entryBound(v.states[0]) + 1 }
	living := func(v gearView) {
		*v.bound = v.clock + maxSession + heroRenewWindow + 1
		*v.expiry = *v.bound + 3_600
	}
	off := func(by int64) func(gearView) { return func(v gearView) { *v.carryBy = by } }
	return []gearRow{
			{p + "GL1", "a reveal applying both held items, the module coin outliving the heroes' bound, which packet 75 carries", both(applied, outliving), ""},
			{p + "GL2", "a reveal applying both held items, packet 75 one second short of the heroes' bound", both(applied, outliving, off(-1)), "bound carried"},
		}, []gearRow{
			{p + "GL3", "a continuing run from equipped records with the items held, the heroes' bound below the module coin's expiry, which packet 75 carries", living, ""},
			{p + "GL4", "a continuing run from equipped records with the items held, packet 75 one second past the heroes' bound", both(living, off(1)), "bound carried"},
		}
}

func TestDuelGear(t *testing.T) {
	d := loadDuel(t)
	f := d.f
	pair := func(records []string) [2][]byte { return [2][]byte{unhex(t, records[0]), unhex(t, records[1])} }
	g, bare, run := gearRecords{t, f.Gear.Revealed, f.AcceptorRating}, pair(f.Friendly.Revealed), f.Gear.Run
	if len(run.Next) != 2 {
		t.Fatal("the geared run settles at once; DGU rows want it to continue")
	}
	rows := func(rows []gearRow) []duelRow {
		out := make([]duelRow, len(rows))
		for i, r := range rows {
			out[i] = duelRow{r.id, r.name, func(c *duelCase) { r.mutate(c.gear()) }, r.want}
		}
		return out
	}
	revealed := func(order [2]int) func() duelCase {
		return func() duelCase {
			c := d.step(t, "reveal", f.Friendly.duelSession, order)
			c.args["sig"], c.outRolls = unhex(t, f.Friendly.Signature), c.inOrder(bare)
			return c
		}
	}
	forfeited := func(order [2]int) func() duelCase {
		return func() duelCase {
			c := d.step(t, "forfeit", f.Forfeit, order)
			d.settle(t, &c, f.Forfeit, 1)
			return c
		}
	}
	running := func(order [2]int) func() duelCase {
		return func() duelCase {
			c := d.step(t, "run", run.duelSession, order)
			c.outRolls = c.inOrder(pair(run.Next))
			wielding([2][]uint16{{boots}, {charm}})(c.gear())
			return c
		}
	}
	booted := func(order [2]int) func() duelCase {
		return func() duelCase {
			c := d.step(t, "reveal", f.Gear.Boots.duelSession, order)
			c.args["sig"], c.outRolls = unhex(t, f.Friendly.Signature), c.inOrder(pair(f.Gear.Boots.Revealed))
			return c
		}
	}
	for _, o := range duelOrders {
		d.rows(t, revealed(o.order), o.rows(rows(g.revealRows("D"))...)...)
		d.rows(t, forfeited(o.order), o.rows(rows(g.forfeitRows("D"))...)...)
		d.rows(t, running(o.order), o.rows(
			duelRow{"DGU1", "run continues from equipped stage-one records, the items still held", nil, ""},
			duelRow{"DGU2", "the next records with the challenger's block bare", func(c *duelCase) {
				next := pair(run.Next)
				next[0] = patch(next[0], 10, bare[0][10:35]...)
				c.outRolls = c.inOrder(next)
			}, "next records"},
		)...)
		reveal, run := g.lifeRows("D")
		d.rows(t, revealed(o.order), o.rows(rows(reveal)...)...)
		d.rows(t, running(o.order), o.rows(rows(run)...)...)
		d.rows(t, booted(o.order), o.rows(rows([]gearRow{
			{"DGB1", "the acceptor's held Swift Boots applied in a fight the challenger loses bare", g.geared([2]byte{0, boots}, [2][]uint16{nil, {boots}}, ""), ""},
			{"DGB2", "the acceptor's Swift Boots declared and not held, written equipped", g.geared([2]byte{0, boots}, [2][]uint16{}, ""), "stage-one records"},
		})...)...)
	}
}

func TestDeathMatchGear(t *testing.T) {
	m := loadMatch(t)
	f := m.f
	pair := func(records []string) [2][]byte { return [2][]byte{unhex(t, records[0]), unhex(t, records[1])} }
	g, bare, b := gearRecords{t, f.Gear.Revealed, f.AcceptorRating}, pair(f.Reveal.Revealed), f.Gear.Burial
	held := wielding([2][]uint16{{boots}, {charm}})
	rows := func(rows []gearRow) []matchRow {
		out := make([]matchRow, len(rows))
		for i, r := range rows {
			out[i] = matchRow{r.id, r.name, func(c *matchCase) { r.mutate(c.gear()) }, r.want, nil}
		}
		return out
	}
	revealed := func(order [2]int) func() matchCase {
		return func() matchCase {
			c := m.step(t, "reveal", f.Reveal.matchSession, order)
			c.args["sig"], c.outRolls = unhex(t, f.Signature), c.inOrder(bare)
			return c
		}
	}
	forfeited := func(order [2]int) func() matchCase {
		return func() matchCase {
			c := m.step(t, "forfeit", f.Forfeit, order)
			m.settle(t, &c, f.Forfeit, 1)
			return c
		}
	}
	running := func(from, to []string, order [2]int) func() matchCase {
		return func() matchCase {
			c := m.step(t, "run", b.matchSession, order)
			c.rolls, c.outRolls = pair(from), c.inOrder(pair(to))
			held(c.gear())
			return c
		}
	}
	for _, o := range duelOrders {
		m.rows(t, revealed(o.order), o.matchRows(rows(g.revealRows("M"))...)...)
		m.rows(t, forfeited(o.order), o.matchRows(rows(g.forfeitRows("M"))...)...)
		m.rows(t, running(b.Revealed, b.First, o.order), o.matchRows(
			matchRow{"MGU1", "run continues from equipped stage-one records, the items still held", nil, "", nil},
			matchRow{"MGU2", "the next records with the challenger's block bare", func(c *matchCase) {
				next := pair(b.First)
				next[0] = patch(next[0], 10, bare[0][10:35]...)
				c.outRolls = c.inOrder(next)
			}, "next records", nil},
		)...)
		m.rows(t, running(b.Before, b.Decided, o.order), o.matchRows(matchRow{"MGU3", "run writes the equipped fight's deciding records", nil, "", nil})...)
		m.rows(t, func() matchCase {
			c := m.buried(t, b, o.order)
			held(c.gear())
			return c
		}, o.matchRows(matchRow{"MGB1", "bury after the equipped fight, the items still held", nil, "", nil})...)
		reveal, run := g.lifeRows("M")
		m.rows(t, revealed(o.order), o.matchRows(rows(reveal)...)...)
		m.rows(t, running(b.Revealed, b.First, o.order), o.matchRows(rows(run)...)...)
	}
}
