package vm

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"maps"
	"math/big"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/btcsuite/btcd/btcec/v2/schnorr"
)

type bagFixture struct {
	NotAfter int64
	Asset    struct {
		Txid string
		Gidx int64
	}
	Fund  outpointFixture
	Stash struct {
		signedStep
		Amount int64
	}
	Unstash struct {
		signedStep
		Amount    int64
		ToProgram string
	}
}

var (
	bagOnce sync.Once
	bagFix  *bagFixture
)

func loadBag(t *testing.T) (*world, *bagFixture) {
	t.Helper()
	w, _ := loadPurse(t)
	bagOnce.Do(func() {
		raw, err := os.ReadFile("testdata/bag.json")
		if err != nil {
			t.Fatal(err)
		}
		var b bagFixture
		if err := json.Unmarshal(raw, &b); err != nil {
			t.Fatal(err)
		}
		bagFix = &b
	})
	if bagFix == nil {
		t.Fatal("bag fixture failed to load")
	}
	return w, bagFix
}

func holding(in vmtest.Input, assets ...vmtest.Asset) vmtest.Input {
	in.Assets = assets
	return in
}

func units(id asset.AssetId, n uint64) vmtest.Asset { return vmtest.Asset{ID: id, Amount: n} }

func bagParams(id asset.AssetId, n uint64) []byte {
	return cat(id.Txid[:], le(int64(id.Index), 2), binary.LittleEndian.AppendUint64(nil, n))
}

// stashStart is the owner's stash of their Fund coin, signed for the coin's outpoint, which it also returns.
func (w *world) stashStart(t *testing.T, b *bagFixture) (func() heroCase, []byte) {
	serial := num(t, w.f.Hero.Serial)
	stashed := units(w.bag, uint64(b.Stash.Amount))
	base := w.purseStart(t, actWitness(t, 6, map[string][]byte{"notAfter": vmtest.ScriptInt(t, b.NotAfter)}),
		[]vmtest.Output{{Script: w.heroTree(t, serial).PkScript, Value: heroValue + carrier, Assets: w.heroCoin(serial, stashed)}}, b.Stash.State)
	unsigned := func() heroCase {
		c := base()
		c.extra = []vmtest.Input{holding(w.fundIn(t, w.owner.pub, carrier, 0), stashed)}
		return c
	}
	fund := w.fundOutpoint(t, unsigned())
	seq := unhex(t, w.f.Hero.Idle.State)[21:25]
	sig := vmtest.SignBIP340(t, w.owner.priv, purseDigest(w.worldID, 6, serial, seq, cat(bagParams(w.bag, stashed.Amount), fund), b.NotAfter))
	return func() heroCase {
		c := unsigned()
		c.witness["sig"] = sig
		return c
	}, fund
}

func (w *world) unstashStart(t *testing.T, b *bagFixture) func() heroCase {
	serial := num(t, w.f.Hero.Serial)
	held, paid := uint64(b.Stash.Amount), uint64(b.Unstash.Amount)
	to := unhex(t, b.Unstash.ToProgram)
	base := w.purseStart(t, actWitness(t, 7, map[string][]byte{
		"key": unhex(t, b.Asset.Txid), "energy": vmtest.ScriptInt(t, b.Asset.Gidx),
		"amount": vmtest.ScriptInt(t, b.Unstash.Amount), "toProgram": to,
		"notAfter": vmtest.ScriptInt(t, b.NotAfter), "sig": unhex(t, b.Unstash.Sig),
	}), []vmtest.Output{
		{Script: w.heroTree(t, serial).PkScript, Value: heroValue - carrier, Assets: w.heroCoin(serial, units(w.bag, held-paid))},
		{Script: p2tr(to), Value: carrier, Assets: []vmtest.Asset{units(w.bag, paid)}},
	}, b.Unstash.State)
	return func() heroCase {
		c := base()
		c.assets = w.heroCoin(serial, units(w.bag, held))
		return c
	}
}

// bagOwnerRows drops ownerRows' bag rows: they assume the hero's bag is unchanged by the spend.
func bagOwnerRows(rows []purseRow) []purseRow {
	return slices.DeleteFunc(rows, func(r purseRow) bool {
		return strings.HasSuffix(r.id, "-bag") || strings.HasSuffix(r.id, "-burn")
	})
}

func TestHeroStash(t *testing.T) {
	w, b := loadBag(t)
	serial := num(t, w.f.Hero.Serial)
	state0 := unhex(t, w.f.Hero.Idle.State)
	n := uint64(b.Stash.Amount)
	start, fund := w.stashStart(t, b)
	digestFor := func(worldID []byte, s int64, seq []byte, id asset.AssetId, amount uint64, outpoint []byte) []byte {
		return purseDigest(worldID, 6, s, seq, cat(bagParams(id, amount), outpoint), b.NotAfter)
	}
	signFor := func(c *heroCase, id asset.AssetId, amount uint64, outpoint []byte) {
		c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, digestFor(w.worldID, serial, state0[21:25], id, amount, outpoint))
	}
	sign := func(c *heroCase, id asset.AssetId, amount uint64) { signFor(c, id, amount, fund) }
	stash := func(c *heroCase, id asset.AssetId, amount uint64, held, after []vmtest.Asset) {
		c.assets, c.outs[0].Assets = w.heroCoin(serial, held...), w.heroCoin(serial, after...)
		c.extra[0].Assets = []vmtest.Asset{units(id, amount)}
		sign(c, id, amount)
	}
	bag, other := units(w.bag, n), w.bags(1)[0]
	room := int64(carrier + purseCap - heroValue)
	high := asset.AssetId{Txid: w.bag.Txid, Index: 1 << 15}
	rows := []purseRow{
		{"ST1", "the owner's stash of their Fund coin into a hero with no bag", nil, "", "", nil},
		{"ST2", "the owner's signature for another amount", func(c *heroCase) { sign(c, w.bag, n+1) }, "owner signed", "", nil},
		{"ST3", "the owner's signature for another asset", func(c *heroCase) { sign(c, other.ID, n) }, "owner signed", "", nil},
		{"ST4", "the Fund coin holds no asset", func(c *heroCase) {
			c.extra[0].Assets, c.outs[0].Assets = nil, w.heroCoin(serial)
		}, "the Fund coin holds one asset", "", nil},
		{"ST5", "the Fund coin holds two assets", func(c *heroCase) {
			c.extra[0].Assets, c.outs[0].Assets = []vmtest.Asset{bag, other}, w.heroCoin(serial, bag, other)
		}, "the Fund coin holds one asset", "at most one asset", nil},
		{"ST6", "the Fund coin holds one HERO unit", func(c *heroCase) {
			c.extra[0].Assets, c.outs[0].Assets = []vmtest.Asset{units(w.hero, 1)}, w.heroCoin(serial+1)
		}, "not the hero asset", "", nil},
		{"ST7", "one sat over the purse cap", func(c *heroCase) {
			c.extra[0].Value, c.outs[0].Value = room+1, heroValue+room+1
		}, "within the purse cap", "", nil},
		{"ST8", "exactly at the purse cap", func(c *heroCase) {
			c.extra[0].Value, c.outs[0].Value = room, heroValue+room
			signFor(c, w.bag, n, w.fundOutpoint(t, *c))
		}, "", "", nil},
		{"ST9", "the hero output one sat short", func(c *heroCase) { c.outs[0].Value-- }, "purse takes the carrier", "into the hero whole", nil},
		{"ST10", "a third input", func(c *heroCase) {
			c.extra = append(c.extra, vmtest.Input{Script: otherScript, Value: 1000})
		}, "two inputs, hero first", "follows a hero", nil},
		{"ST11", "no Fund coin", func(c *heroCase) { c.extra, c.outs[0].Assets = nil, w.heroCoin(serial) }, "two inputs, hero first", "", nil},
		{"ST12", "the Fund coin at index 0", func(c *heroCase) { c.lead, c.extra = c.extra, nil }, "two inputs, hero first", "follows a hero", nil},
		{"ST13", "two outputs", func(c *heroCase) { c.outs = append(c.outs, vmtest.Output{Script: otherScript}) }, "one output", "one output", nil},
		{"ST14", "one stashed unit burned", func(c *heroCase) {
			c.outs[0].Assets = w.heroCoin(serial, units(w.bag, n-1))
		}, "bag takes the units", "every unit onto the hero", nil},
		{"ST15", "every stashed unit burned", func(c *heroCase) { c.outs[0].Assets = w.heroCoin(serial) }, "bag takes the units", "every unit onto the hero", nil},
		{"ST16", "a top-up of a kind the hero holds", func(c *heroCase) {
			stash(c, w.bag, n, []vmtest.Asset{units(w.bag, 5)}, []vmtest.Asset{units(w.bag, n+5)})
		}, "", "", nil},
		{"ST17", "a top-up that drops the units held", func(c *heroCase) {
			stash(c, w.bag, n, []vmtest.Asset{units(w.bag, 5)}, []vmtest.Asset{bag})
		}, "bag takes the units", "every unit onto the hero", nil},
		{"ST18", "a sixth kind beside five", func(c *heroCase) {
			stash(c, w.bag, n, w.bags(5), append(w.bags(5), bag))
		}, "", "", nil},
		{"ST19", "a seventh kind beside six", func(c *heroCase) {
			stash(c, w.bag, n, w.bags(6), append(w.bags(6), bag))
		}, "at most six kinds in the bag", "", nil},
		{"ST20", "a top-up of one of six kinds", func(c *heroCase) {
			stash(c, w.bag, n, append(w.bags(5), units(w.bag, 5)), append(w.bags(5), units(w.bag, n+5)))
		}, "", "", nil},
		{"ST21", "another kind on the hero burned", func(c *heroCase) {
			stash(c, w.bag, n, []vmtest.Asset{other}, []vmtest.Asset{bag})
		}, "hero continues", "", []string{"source assets"}},
		{"ST22", "an asset issued onto the hero", func(c *heroCase) { c.groups = asset.Packet{issue(0, 5)} }, "hero continues", "", []string{"source assets"}},
		{"ST23", "an asset issued to the extension output", func(c *heroCase) { c.groups = asset.Packet{issue(1, 5)} }, "nothing made or destroyed", "", nil},
		{"ST24", "seventeen asset groups", func(c *heroCase) {
			for range 15 {
				c.groups = append(c.groups, issue(1, 1))
			}
		}, "at most 16 asset groups", "", nil},
		{"ST25", "seq not advanced", func(c *heroCase) { c.outStates[0] = state0 }, "state", "", nil},
		{"ST26", "group index 32768", func(c *heroCase) { stash(c, high, n, nil, []vmtest.Asset{units(high, n)}) }, "", "", nil},
		{"ST27", "2^64-1 units", func(c *heroCase) {
			stash(c, w.bag, 1<<64-1, nil, []vmtest.Asset{units(w.bag, 1<<64-1)})
		}, "", "", nil},
		{"ST28", "the first signature on the coin it already moved", func(c *heroCase) {
			c.states[0], c.outStates[0] = advanced(state0), advanced(advanced(state0))
		}, "owner signed", "", nil},
		{"ST29", "the owner's signature for another Fund coin with the same units", func(c *heroCase) {
			c.extra[0].Prev = vmtest.CreatingTx(t, c.extra[0].Instance.PkScript, carrier, 9)
		}, "owner signed", "", nil},
		{"ST30", "a Fund coin at output 1 of its transaction, signed for that outpoint", func(c *heroCase) {
			atSecondOutput(t, c)
			signFor(c, w.bag, n, w.fundOutpoint(t, *c))
		}, "", "", nil},
		{"ST31", "a Fund coin holding one more sat than the one signed for", func(c *heroCase) {
			c.extra[0].Value, c.outs[0].Value = carrier+1, heroValue+carrier+1
		}, "owner signed", "", nil},
	}
	rows = append(rows, bagOwnerRows(w.ownerRows(t, "ST", serial, func(worldID []byte, s int64, seq []byte) []byte {
		return digestFor(worldID, s, seq, w.bag, n, fund)
	}, clockAt))...)
	rows = append(rows, unused("ST-unused", "key", "program", "card", "amount", "toProgram", "energy", "t")...)
	w.runPurse(t, start, append(rows, fields("ST-field", "seq")...))
}

func TestHeroUnstash(t *testing.T) {
	w, b := loadBag(t)
	serial := num(t, w.f.Hero.Serial)
	state0 := unhex(t, w.f.Hero.Idle.State)
	to, held, paid := unhex(t, b.Unstash.ToProgram), uint64(b.Stash.Amount), uint64(b.Unstash.Amount)
	digestFor := func(worldID []byte, s int64, seq []byte, id asset.AssetId, amount uint64, program []byte) []byte {
		return purseDigest(worldID, 7, s, seq, cat(bagParams(id, amount), program), b.NotAfter)
	}
	sign := func(c *heroCase, id asset.AssetId, amount uint64, program []byte) {
		c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, digestFor(w.worldID, serial, state0[21:25], id, amount, program))
	}
	name := func(c *heroCase, id asset.AssetId) {
		c.witness["key"], c.witness["energy"] = id.Txid[:], vmtest.ScriptInt(t, int64(id.Index))
	}
	unstash := func(c *heroCase, id asset.AssetId, from, amount uint64) {
		name(c, id)
		c.witness["amount"] = vmtest.ScriptBigInt(t, new(big.Int).SetUint64(amount))
		c.assets, c.outs[0].Assets, c.outs[1].Assets = w.heroCoin(serial, units(id, from)), w.heroCoin(serial), nil
		if from > amount {
			c.outs[0].Assets = w.heroCoin(serial, units(id, from-amount))
		}
		if amount > 0 {
			c.outs[1].Assets = []vmtest.Asset{units(id, amount)}
		}
		sign(c, id, amount, to)
	}
	other := w.bags(1)[0]
	high := asset.AssetId{Txid: w.bag.Txid, Index: 1 << 15}
	rows := []purseRow{
		{"UN1", "fixture's unstash of four units to the receiver's program", nil, "", "", nil},
		{"UN2", "the owner's signature for another amount", func(c *heroCase) { sign(c, w.bag, paid+1, to) }, "owner signed", "", nil},
		{"UN3", "the owner's signature for another destination", func(c *heroCase) { sign(c, w.bag, paid, w.stranger.program) }, "owner signed", "", nil},
		{"UN4", "the owner's signature for another asset", func(c *heroCase) { sign(c, other.ID, paid, to) }, "owner signed", "", nil},
		{"UN5", "the whole holding, the kind gone from the hero", func(c *heroCase) { unstash(c, w.bag, held, held) }, "", "", nil},
		{"UN6", "one unit more than the hero holds", func(c *heroCase) { unstash(c, w.bag, held, held+1) }, "bag gives the units", "", nil},
		{"UN7", "zero units", func(c *heroCase) { unstash(c, w.bag, held, 0) }, "units to the program", "", nil},
		{"UN8", "a negative amount", func(c *heroCase) { setInt(t, c, "amount", -1) }, "unsigned field fits", "", nil},
		{"UN9", "group index past two bytes", func(c *heroCase) { setInt(t, c, "energy", 1<<16) }, "unsigned field fits", "", nil},
		{"UN10", "group index 32768", func(c *heroCase) { unstash(c, high, held, paid) }, "", "", nil},
		{"UN11", "2^64-1 units, all of them", func(c *heroCase) { unstash(c, w.bag, 1<<64-1, 1<<64-1) }, "", "", nil},
		{"UN12", "an asset the hero does not hold", func(c *heroCase) {
			name(c, other.ID)
			sign(c, other.ID, paid, to)
			c.outs[0].Assets, c.outs[1].Assets = w.heroCoin(serial, units(w.bag, held)), nil
		}, "bag gives the units", "", nil},
		{"UN13", "the HERO asset named", func(c *heroCase) { name(c, w.hero) }, "not the hero asset", "", nil},
		{"UN14", "the payment to another program", func(c *heroCase) { c.outs[1].Script = p2tr(w.stranger.program) }, "units to the program", "", nil},
		{"UN15", "the payment at witness version 0", func(c *heroCase) { c.outs[1].Script = append([]byte{0x00, 0x20}, to...) }, "units to the program", "", nil},
		{"UN16", "the payment one sat short", func(c *heroCase) { c.outs[1].Value-- }, "units to the program", "", nil},
		{"UN17", "the payment one sat over", func(c *heroCase) { c.outs[1].Value++ }, "units to the program", "", nil},
		{"UN18", "the payment one unit short, the unit burned", func(c *heroCase) {
			c.outs[1].Assets = []vmtest.Asset{units(w.bag, paid-1)}
		}, "units to the program", "", nil},
		{"UN19", "the payment's units burned", func(c *heroCase) { c.outs[1].Assets = nil }, "units to the program", "", nil},
		{"UN20", "the hero keeps one unit more", func(c *heroCase) {
			c.outs[0].Assets = w.heroCoin(serial, units(w.bag, held-paid+1))
		}, "bag gives the units", "", nil},
		{"UN21", "the hero output one sat short", func(c *heroCase) { c.outs[0].Value-- }, "hero keeps the rest", "", nil},
		{"UN22", "a purse of 659 sats", func(c *heroCase) { c.inputValue, c.outs[0].Value = 2*carrier-1, carrier-1 }, "purse pays the carrier", "", nil},
		{"UN23", "a purse of exactly 660 sats", func(c *heroCase) { c.inputValue, c.outs[0].Value = 2*carrier, carrier }, "", "", nil},
		{"UN24", "a second input", func(c *heroCase) { c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}} }, "one input", "", nil},
		{"UN25", "a third output", func(c *heroCase) { c.outs = append(c.outs, vmtest.Output{Script: otherScript}) }, "two outputs", "", nil},
		{"UN26", "the payment output dropped", func(c *heroCase) { c.outs = c.outs[:1] }, "two outputs", "", nil},
		{"UN27", "another kind kept", func(c *heroCase) {
			c.assets, c.outs[0].Assets = w.heroCoin(serial, units(w.bag, held), other), w.heroCoin(serial, units(w.bag, held-paid), other)
		}, "", "", nil},
		{"UN28", "another kind moved onto the payment", func(c *heroCase) {
			c.assets = w.heroCoin(serial, units(w.bag, held), other)
			c.outs[1].Assets = []vmtest.Asset{units(w.bag, paid), other}
		}, "hero continues", "", []string{"source assets"}},
		{"UN29", "an asset issued onto the payment", func(c *heroCase) { c.groups = asset.Packet{issue(1, 5)} }, "nothing made or destroyed", "", nil},
		{"UN30", "seventeen asset groups", func(c *heroCase) {
			for range 15 {
				c.groups = append(c.groups, issue(1, 1))
			}
		}, "at most 16 asset groups", "", nil},
		{"UN31", "a 31-byte asset txid", func(c *heroCase) { c.witness["key"] = c.witness["key"][:31] },
			"AssetId bagId = AssetId { txid: bytes32(key)", "", []string{"OP_EQUALVERIFY failed"}},
		{"UN32", "a 31-byte program", func(c *heroCase) { c.witness["toProgram"] = to[:31] }, witnessWidth, "", nil},
		{"UN33", "seq not advanced", func(c *heroCase) { c.outStates[0] = state0 }, "state", "", nil},
		{"UN34", "the fixture's signature on the coin it already moved", func(c *heroCase) {
			c.states[0], c.outStates[0] = advanced(state0), advanced(advanced(state0))
		}, "owner signed", "", nil},
	}
	rows = append(rows, bagOwnerRows(w.ownerRows(t, "UN", serial, func(worldID []byte, s int64, seq []byte) []byte {
		return digestFor(worldID, s, seq, w.bag, paid, to)
	}, clockAt))...)
	rows = append(rows, unused("UN-unused", "program", "card", "t")...)
	w.runPurse(t, w.unstashStart(t, b), append(rows, fields("UN-field", "seq")...))
}

// TestBagKept runs the spends below on a hero holding two bag kinds.
func TestBagKept(t *testing.T) {
	w, p := loadPurse(t)
	kit := loadKit(t)
	f := kit.f
	serial := num(t, w.f.Hero.Serial)
	kinds := []vmtest.Asset{units(w.bag, 10), w.bags(1)[0]}
	signed := func(code int64, sig string, more map[string][]byte) map[string][]byte {
		witness := map[string][]byte{"notAfter": vmtest.ScriptInt(t, p.NotAfter), "sig": unhex(t, sig)}
		maps.Copy(witness, more)
		return actWitness(t, code, witness)
	}
	to := unhex(t, p.Withdraw.ToProgram)
	withdraw := w.purseStart(t, signed(2, p.Withdraw.Sig, map[string][]byte{
		"amount": vmtest.ScriptInt(t, p.Withdraw.Amount), "toProgram": to,
	}), []vmtest.Output{w.heroOutput(t, serial, heroValue-p.Withdraw.Amount), {Script: p2tr(to), Value: p.Withdraw.Amount}}, p.Withdraw.State)
	deposit, _ := w.depositStart(t, p)
	train := w.purseStart(t, signed(4, p.Train.Sig, map[string][]byte{
		"energy": vmtest.ScriptInt(t, p.Train.Energy), "t": vmtest.ScriptInt(t, p.Train.T),
	}), []vmtest.Output{w.heroOutput(t, serial, heroValue)}, p.Train.State)
	bump := w.purseStart(t, signed(5, p.Bump.Sig, nil), []vmtest.Output{w.heroOutput(t, serial, heroValue)}, p.Bump.State)
	follow := func() heroCase {
		c := w.engagement(t)
		c.lead = []vmtest.Input{{Instance: w.heroTree(t, c.serial), Function: c.fn,
			Witness: w.heroArt.Witness(t, c.fn, c.witness), Value: heroValue, Assets: c.assets,
			Packets: packets(c.sheets, c.states, nil)}}
		c.fn, c.serial, c.tree, c.assets, c.witness, c.extra = "follow", kit.b, kit.b, c.extra[0].Assets, nil, nil
		c.sheets, c.states = [][]byte{kit.sb}, [][]byte{unhex(t, f.Pair.Idle.State)}
		return c
	}
	const continues, renewal = "hero continues", "requireRenewal(renewWindow);"
	for _, k := range []struct {
		name          string
		start         func() heroCase
		at, to        int // the hero's output, and the output a moved unit takes (-1 adds one)
		moved, burned string
	}{
		{"transfer", func() heroCase { return kit.transfer(t, kit.a, w.owner, w.receiver, kit.sa, kit.idleA, 5) }, 0, -1, continues, continues},
		{"hatch", func() heroCase { return w.hatchCase(t) }, 0, -1, continues, continues},
		{"renew", func() heroCase { return kit.renewal(t, kit.idleA, now, now+3600) }, 0, -1, renewal, renewal},
		{"enter", func() heroCase { return kit.entry(t, kit.a, w.owner, kit.sa, kit.idleA, f.Terms, f.T, f.NotAfter, 5) }, 0, -1, continues, continues},
		{"engage", func() heroCase { return w.engagement(t) }, 0, 1, continues, continues},
		{"follow", follow, 1, 0, continues, continues},
		{"obey", func() heroCase { return kit.soloStep(t) }, 1, 0, continues, continues},
		{"abort", func() heroCase {
			return kit.abortion(t, kit.a, kit.sa, kit.solo, unhex(t, f.Entry.Cleared), kit.deadline, f.T+86_016)
		}, 0, -1, continues, continues},
		{"deposit", deposit, 0, -1, "one output", continues},
		{"withdraw", withdraw, 0, 1, continues, continues},
		{"train", func() heroCase {
			c := train()
			c.clock = p.Train.T
			return c
		}, 0, -1, continues, continues},
		{"bump", bump, 0, -1, continues, continues},
	} {
		hint := func(want string) []string {
			if want == continues || want == renewal {
				return []string{"source assets"}
			}
			return nil
		}
		w.runHero(t, func() heroCase {
			c := k.start()
			c.assets, c.outs[k.at].Assets = w.heroCoin(c.serial, kinds...), w.heroCoin(c.serial, kinds...)
			return c
		}, []heroRow{
			{k.name + "-kept", "two bag kinds kept", nil, "", nil},
			{k.name + "-moved", "one bag unit moved to another output", func(c *heroCase) {
				c.outs[k.at].Assets = w.heroCoin(c.serial, kinds[0], units(kinds[1].ID, 9))
				unit := units(kinds[1].ID, 1)
				if k.to < 0 {
					c.outs = append(c.outs, vmtest.Output{Script: otherScript, Assets: []vmtest.Asset{unit}})
				} else {
					c.outs[k.to].Assets = append(slices.Clone(c.outs[k.to].Assets), unit)
				}
			}, k.moved, hint(k.moved)},
			{k.name + "-burned", "one bag kind burned", func(c *heroCase) {
				c.outs[k.at].Assets = w.heroCoin(c.serial, kinds[0])
			}, k.burned, hint(k.burned)},
		})
	}
}

func TestFundUnitsThroughDeposit(t *testing.T) {
	w, p := loadPurse(t)
	serial := num(t, w.f.Hero.Serial)
	start, _ := w.depositStart(t, p)
	id := w.bag
	// moved is one group of the bag asset: ten units from each of vins, ten to each of vouts.
	moved := func(vins []uint16, vouts ...uint16) func(*heroCase) {
		return func(c *heroCase) {
			g := asset.AssetGroup{AssetId: &id}
			for _, v := range vins {
				g.Inputs = append(g.Inputs, asset.AssetInput{Type: asset.AssetInputTypeLocal, Vin: v, Amount: 10})
			}
			for _, v := range vouts {
				g.Outputs = append(g.Outputs, asset.AssetOutput{Type: asset.AssetOutputTypeLocal, Vout: v, Amount: 10})
			}
			c.groups = asset.Packet{g}
		}
	}
	w.runPurse(t, start, []purseRow{
		{"DZ0", "the Fund coin's units onto the hero", func(c *heroCase) {
			c.extra[0].Assets, c.outs[0].Assets = []vmtest.Asset{units(id, 10)}, w.heroCoin(serial, units(id, 10))
		}, "hero continues", "", []string{"source assets"}},
		{"DZ1", "the Fund coin's units to the extension output", moved([]uint16{1}, 1), "", "every unit onto the hero", nil},
		{"DZ2", "the Fund coin's units to the anchor output", moved([]uint16{1}, 2), "", "every unit onto the hero", nil},
		// Output 0 holds ten units here, so only the sum with the hero's own catches the Fund coin's leaving.
		{"DZ3", "the Fund coin's units to the extension, the hero keeping ten of its own", moved([]uint16{0, 1}, 0, 1), "", "every unit onto the hero", nil},
	})
}

func TestBagFixtureAgreement(t *testing.T) {
	w, b := loadBag(t)
	serial := num(t, w.f.Hero.Serial)
	idle := unhex(t, w.f.Hero.Idle.State)
	if !bytes.Equal(unhex(t, b.Asset.Txid), w.bag.Txid[:]) || b.Asset.Gidx != int64(w.bag.Index) {
		t.Fatal("the fixture's asset is not the table's bag")
	}
	if !bytes.Equal(unhex(t, b.Unstash.ToProgram), w.receiver.program) {
		t.Fatal("the unstash pays another program than the receiver's")
	}
	key, err := schnorr.ParsePubKey(w.owner.pub)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name   string
		step   signedStep
		digest []byte
	}{
		{"stash", b.Stash.signedStep, purseDigest(w.worldID, 6, serial, idle[21:25],
			cat(bagParams(w.bag, uint64(b.Stash.Amount)), unhex(t, b.Fund.Txid), le(b.Fund.Vout, 4)), b.NotAfter)},
		{"unstash", b.Unstash.signedStep, purseDigest(w.worldID, 7, serial, idle[21:25],
			cat(bagParams(w.bag, uint64(b.Unstash.Amount)), w.receiver.program), b.NotAfter)},
	} {
		if !bytes.Equal(c.digest, unhex(t, c.step.Digest)) {
			t.Fatalf("%s digest %x, fixture %s", c.name, c.digest, c.step.Digest)
		}
		sig, err := schnorr.ParseSignature(unhex(t, c.step.Sig))
		if err != nil || !sig.Verify(c.digest, key) {
			t.Fatalf("%s: the owner's signature does not verify: %v", c.name, err)
		}
		if !bytes.Equal(advanced(idle), unhex(t, c.step.State)) {
			t.Fatalf("%s state %s, want only seq advanced", c.name, c.step.State)
		}
	}
}
