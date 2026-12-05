package vm

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"maps"
	"os"
	"slices"
	"sync"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	arklib "github.com/arkade-os/arkd/pkg/ark-lib"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/btcec/v2/schnorr"
	"github.com/btcsuite/btcd/txscript/v2"
	"github.com/btcsuite/btcd/wire/v2"
)

const purseCap = 1_000_000

type signedStep struct{ Digest, Sig, State string }

type outpointFixture struct {
	Txid string
	Vout int64
}

type purseFixture struct {
	NotAfter int64
	Fund     outpointFixture
	Withdraw struct {
		signedStep
		Amount    int64
		ToProgram string
	}
	Deposit struct {
		signedStep
		Amount int64
	}
	Train struct {
		signedStep
		T, Energy int64
	}
	Bump signedStep
}

var (
	purseOnce sync.Once
	purseFix  *purseFixture
	fundArt   *vmtest.Artifact
	funds     = map[string]*vmtest.Instance{}
)

func loadPurse(t *testing.T) (*world, *purseFixture) {
	t.Helper()
	w := load(t)
	purseOnce.Do(func() {
		raw, err := os.ReadFile("testdata/purse.json")
		if err != nil {
			t.Fatal(err)
		}
		var p purseFixture
		if err := json.Unmarshal(raw, &p); err != nil {
			t.Fatal(err)
		}
		fundArt = vmtest.Compile(t, "../../contracts/kernel/fund.ark")
		purseFix = &p
	})
	if purseFix == nil {
		t.Fatal("purse fixture failed to load")
	}
	return w, purseFix
}

func (w *world) fundTree(t *testing.T, key []byte) *vmtest.Instance {
	if inst, ok := funds[string(key)]; ok {
		return inst
	}
	values := map[string][]byte{"ownerKey": key}
	vmtest.PutAssetID(t, values, "heroAsset", w.hero)
	inst := vmtest.Tree(t, fundArt, values, w.server, w.emu.PubKey())
	funds[string(key)] = inst
	return inst
}

func purseDigest(worldID []byte, code byte, serial int64, seq, params []byte, notAfter int64) []byte {
	return digest(0, worldID, []byte{code}, le(serial, 8), seq, params, le(notAfter, 5))
}

func advanced(state []byte) []byte {
	return patch(state, 21, le(int64(binary.LittleEndian.Uint32(state[21:25]))+1, 4)...)
}

func trainedState(state []byte, at, energy int64) []byte {
	ea := max(int64(binary.LittleEndian.Uint32(state[12:16])), at-100*360) + energy*360
	xp := int64(binary.LittleEndian.Uint32(state[8:12])) + energy*10
	return advanced(patch(state, 8, cat(le(xp, 4), le(ea, 4))...))
}

var stateFields = []struct {
	name   string
	offset int
}{
	{"serial", 0}, {"xp", 8}, {"energyAt", 12}, {"fertileAt", 16}, {"breedsLeft", 20}, {"seq", 21}, {"epoch", 25},
	{"sessionNonce", 27}, {"mode", 31}, {"modeRound", 32}, {"sessionModule", 40}, {"sessionId", 72}, {"partner", 84},
	{"valueFloor", 92}, {"sessionFlags", 100}, {"sessionStart", 101}, {"sessionExpiry", 105}, {"sessionEnergy", 109},
}

// purseRow is one spend of a purse function; fund is the verdict of each Fund or BuyOffer input, when the row has one.
type purseRow struct {
	id, name   string
	mutate     func(*heroCase)
	want, fund string
	vm         []string
}

func (w *world) runPurse(t *testing.T, start func() heroCase, rows []purseRow) {
	for _, r := range rows {
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			c := start()
			if r.mutate != nil {
				r.mutate(&c)
			}
			if c.expiry == 0 {
				c.expiry = c.clock + healthy
			}
			ptx, vin := w.buildHero(t, c)
			verdicts := []verdict{{w.heroTree(t, c.tree), c.fn, vin, r.want, r.vm}}
			for i, in := range slices.Concat(c.lead, []vmtest.Input{{}}, c.extra) {
				if in.Instance != nil && (in.Instance.Contract == fundArt || in.Instance.Contract == w.buyOfferArt) {
					verdicts = append(verdicts, verdict{in.Instance, in.Function, i + vin - len(c.lead), r.fund, nil})
				}
			}
			w.check(t, r.id, ptx, c.clock, c.expiry, c.message, verdicts...)
		})
	}
}

func fields(id string, moved ...string) []purseRow {
	var rows []purseRow
	for _, f := range stateFields {
		if !slices.Contains(moved, f.name) {
			rows = append(rows, purseRow{id + "-" + f.name, f.name + " changed in packet 73", func(c *heroCase) {
				c.outStates[0] = flip(c.outStates[0], f.offset)
			}, "state", "", nil})
		}
	}
	return rows
}

// ownerRows are the refusals the four purse functions share. digestFor signs the start case's
// parameters; at moves the clock, and for train the time it charges at.
func (w *world) ownerRows(t *testing.T, id string, serial int64, digestFor func(worldID []byte, serial int64, seq []byte) []byte, at func(*heroCase, int64)) []purseRow {
	sign := func(c *heroCase, key *btcec.PrivateKey, worldID []byte, s int64, seq []byte) {
		c.witness["sig"] = vmtest.SignBIP340(t, key, digestFor(worldID, s, seq))
	}
	seq := func(c *heroCase) []byte { return c.states[0][21:25] }
	other := sheet(base+99, w.stranger.pub, w.stranger.program, make([]byte, 32), 0, 0, 0)
	bag := vmtest.Asset{ID: w.bag, Amount: 10}
	return []purseRow{
		{id + "-key", "signed by another key", func(c *heroCase) { sign(c, w.stranger.priv, w.worldID, serial, seq(c)) }, "owner signed", "", nil},
		{id + "-serial", "the owner's signature for another serial", func(c *heroCase) {
			sign(c, w.owner.priv, w.worldID, serial+1, seq(c))
		}, "owner signed", "", nil},
		{id + "-world", "the owner's signature for another world", func(c *heroCase) {
			sign(c, w.owner.priv, bytes.Repeat([]byte{0xee}, 32), serial, seq(c))
		}, "owner signed", "", nil},
		{id + "-seq", "the owner's signature for the next seq", func(c *heroCase) {
			sign(c, w.owner.priv, w.worldID, serial, advanced(c.states[0])[21:25])
		}, "owner signed", "", nil},
		{id + "-expired", "clock at notAfter", func(c *heroCase) { at(c, purseFix.NotAfter) }, "not expired", "", nil},
		{id + "-live", "clock one second before notAfter", func(c *heroCase) { at(c, purseFix.NotAfter-1) }, "", "", nil},
		{id + "-egg", "the hero is an egg", func(c *heroCase) { c.states[0] = patch(c.states[0], 31, 1) }, "idle", "", nil},
		{id + "-session", "the hero is in a session", func(c *heroCase) { c.states[0] = patch(c.states[0], 31, 2) }, "idle", "", nil},
		{id + "-proof", "inside an intent proof", func(c *heroCase) { c.proof, c.message = true, register }, "not in a proof", "not in a proof", nil},
		{id + "-sheet", "a genome byte changed in packet 72", func(c *heroCase) { c.outSheets[0] = flip(c.outSheets[0], 80) }, "sheet", "", nil},
		{id + "-sheets", "packet 72 absent", func(c *heroCase) { c.outSheets = nil }, "sheet", "", nil},
		{id + "-states", "packet 73 absent", func(c *heroCase) { c.outStates = nil }, "state", "", nil},
		{id + "-roll", "packet 74 present", func(c *heroCase) { c.outRolls = [][]byte{roll(serial, 1)} }, "no roll", "", nil},
		{id + "-seqfull", "seq 2^32-1 cannot advance", func(c *heroCase) {
			c.states[0] = patch(c.states[0], 21, le(1<<32-1, 4)...)
			sign(c, w.owner.priv, w.worldID, serial, seq(c))
		}, "counter full", "", nil},
		{id + "-notAfter", "notAfter past five bytes", func(c *heroCase) { setInt(t, c, "notAfter", 1<<40) }, "unsigned field fits", "", nil},
		{id + "-slot", "slot past the records", func(c *heroCase) { setInt(t, c, "slot", 1) }, "slot in range", "", nil},
		{id + "-other", "slot holds another hero's records", func(c *heroCase) {
			c.sheets, c.states = [][]byte{other, c.sheets[0]}, [][]byte{patch(c.states[0], 0, le(base+99, 8)...), c.states[0]}
		}, "slot holds my record", "the funder's hero", nil},
		{id + "-sheetslot", "slot holds my state but is past the sheets", func(c *heroCase) {
			c.states = [][]byte{patch(c.states[0], 0, le(base+99, 8)...), c.states[0]}
			setInt(t, c, "slot", 1)
		}, "slot in range", "", nil},
		{id + "-othersheet", "slot holds my state and another hero's sheet", func(c *heroCase) {
			c.sheets = [][]byte{other}
		}, "slot holds my record", "the funder's hero", nil},
		{id + "-base", "a coin holding 1 HERO", func(c *heroCase) { c.assets, c.outs[0].Assets = w.heroCoin(1), w.heroCoin(1) }, "a hero", "a hero", nil},
		{id + "-bag", "a bag asset kept on the hero", func(c *heroCase) {
			c.assets = w.heroCoin(c.serial, bag)
			c.outs[0].Assets = c.assets
		}, "", "", nil},
		{id + "-burn", "a bag asset on the hero burned", func(c *heroCase) {
			c.assets = w.heroCoin(c.serial, bag)
		}, "hero continues", "", []string{"source assets"}},
		{id + "-script", "the hero output at another script", func(c *heroCase) { c.outs[0].Script = otherScript }, "hero continues", "into the hero whole", []string{"source script"}},
	}
}

func clockAt(c *heroCase, at int64) { c.clock = at }

// actWitness is act's witness for one action: every field the action does not use at its pin.
func actWitness(t *testing.T, code int64, used map[string][]byte) map[string][]byte {
	witness := map[string][]byte{
		"code": vmtest.ScriptInt(t, code), "slot": {}, "key": {}, "program": {}, "card": {},
		"amount": {}, "toProgram": make([]byte, 32), "energy": {}, "t": {}, "notAfter": {}, "sig": {},
	}
	maps.Copy(witness, used)
	return witness
}

var unpinned = map[string][][]byte{
	"key": {{0}}, "program": {{0}}, "card": {{0}}, "toProgram": {bytes.Repeat([]byte{1}, 32)},
	"amount": {{1}, {0}}, "energy": {{1}, {0}}, "t": {{1}, {0}},
}

// unused are the rows where one field the action does not use leaves its pin: a value, then zero in a non-minimal push.
func unused(id string, names ...string) []purseRow {
	var rows []purseRow
	for _, name := range names {
		for i, value := range unpinned[name] {
			rows = append(rows, purseRow{id + "-" + name + []string{"", "-nonminimal"}[i], name + " set to 0x" + hex.EncodeToString(value),
				func(c *heroCase) { c.witness[name] = value }, "unused fields empty", "", nil})
		}
	}
	return rows
}

func (w *world) fundIn(t *testing.T, key []byte, value, slot int64) vmtest.Input {
	return vmtest.Input{Instance: w.fundTree(t, key), Function: "deposit", Value: value,
		Witness: fundArt.Witness(t, "deposit", map[string][]byte{"slot": vmtest.ScriptInt(t, slot)})}
}

// fundOutpoint is what tx.inputs[1].outpoint reads in c's spend: the txid in internal byte order, then the vout.
func (w *world) fundOutpoint(t *testing.T, c heroCase) []byte {
	ptx, vin := w.buildHero(t, c)
	op := ptx.UnsignedTx.TxIn[vin+1].PreviousOutPoint
	return cat(op.Hash[:], le(int64(op.Index), 4))
}

func atSecondOutput(t *testing.T, c *heroCase) {
	in := &c.extra[0]
	prev := vmtest.CreatingTx(t, otherScript, 1000, 5)
	prev.TxOut = slices.Insert(prev.TxOut, 1, wire.NewTxOut(in.Value, in.Instance.PkScript))
	in.Prev, in.Vout = prev, 1
}

// depositStart is the owner's deposit of their Fund coin, signed for the coin's outpoint, which it also returns.
func (w *world) depositStart(t *testing.T, p *purseFixture) (func() heroCase, []byte) {
	serial := num(t, w.f.Hero.Serial)
	base := w.purseStart(t, actWitness(t, 3, map[string][]byte{"notAfter": vmtest.ScriptInt(t, p.NotAfter)}),
		[]vmtest.Output{w.heroOutput(t, serial, heroValue+p.Deposit.Amount)}, p.Deposit.State)
	unsigned := func() heroCase {
		c := base()
		c.extra = []vmtest.Input{w.fundIn(t, w.owner.pub, p.Deposit.Amount, 0)}
		return c
	}
	fund := w.fundOutpoint(t, unsigned())
	seq := unhex(t, w.f.Hero.Idle.State)[21:25]
	sig := vmtest.SignBIP340(t, w.owner.priv, purseDigest(w.worldID, 3, serial, seq, cat(le(p.Deposit.Amount, 8), fund), p.NotAfter))
	return func() heroCase {
		c := unsigned()
		c.witness["sig"] = sig
		return c
	}, fund
}

func (w *world) purseStart(t *testing.T, witness map[string][]byte, outs []vmtest.Output, state string) func() heroCase {
	serial := num(t, w.f.Hero.Serial)
	sheet0, state0 := unhex(t, w.f.Hero.Idle.Sheet), unhex(t, w.f.Hero.Idle.State)
	return func() heroCase {
		return heroCase{
			fn: "act", serial: serial, tree: serial, assets: w.heroCoin(serial),
			sheets: [][]byte{sheet0}, states: [][]byte{state0}, witness: maps.Clone(witness), clock: now,
			outs: slices.Clone(outs), outSheets: [][]byte{sheet0}, outStates: [][]byte{unhex(t, state)},
		}
	}
}

func TestHeroWithdraw(t *testing.T) {
	w, p := loadPurse(t)
	serial := num(t, w.f.Hero.Serial)
	state0 := unhex(t, w.f.Hero.Idle.State)
	to, amount := unhex(t, p.Withdraw.ToProgram), p.Withdraw.Amount
	digestFor := func(worldID []byte, s int64, seq []byte, a int64, program []byte) []byte {
		return purseDigest(worldID, 2, s, seq, cat(le(a, 8), program), p.NotAfter)
	}
	start := w.purseStart(t, actWitness(t, 2, map[string][]byte{
		"amount": vmtest.ScriptInt(t, amount), "toProgram": to,
		"notAfter": vmtest.ScriptInt(t, p.NotAfter), "sig": unhex(t, p.Withdraw.Sig),
	}), []vmtest.Output{w.heroOutput(t, serial, heroValue-amount), {Script: p2tr(to), Value: amount}}, p.Withdraw.State)
	pay := func(c *heroCase, a int64) {
		setInt(t, c, "amount", a)
		c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, digestFor(w.worldID, serial, state0[21:25], a, to))
		c.outs[0].Value, c.outs[1].Value = heroValue-a, a
	}
	held := int64(heroValue - carrier)
	rows := []purseRow{
		{"W1", "fixture's withdrawal to the receiver's program", nil, "", "", nil},
		{"W2", "the owner's signature for another amount", func(c *heroCase) {
			c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, digestFor(w.worldID, serial, state0[21:25], amount+1, to))
		}, "owner signed", "", nil},
		{"W3", "the owner's signature for another destination", func(c *heroCase) {
			c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, digestFor(w.worldID, serial, state0[21:25], amount, w.stranger.program))
		}, "owner signed", "", nil},
		{"W4", "one sat more than the purse holds", func(c *heroCase) { pay(c, held+1) }, "purse holds the amount", "", nil},
		{"W5", "exactly the purse, leaving the carrier", func(c *heroCase) { pay(c, held) }, "", "", nil},
		{"W6", "an empty purse, the hero at the carrier", func(c *heroCase) {
			pay(c, carrier)
			c.inputValue, c.outs[0].Value = carrier, 0
		}, "purse holds the amount", "", nil},
		{"W7", "329 sats", func(c *heroCase) { pay(c, carrier-1) }, "at least the carrier", "", nil},
		{"W8", "exactly 330 sats", func(c *heroCase) { pay(c, carrier) }, "", "", nil},
		{"W9", "a negative amount", func(c *heroCase) { setInt(t, c, "amount", -1) }, "at least the carrier", "", nil},
		{"W10", "the payment to another program", func(c *heroCase) { c.outs[1].Script = p2tr(w.stranger.program) }, "amount to the program", "", nil},
		{"W11", "the payment at witness version 0", func(c *heroCase) { c.outs[1].Script = append([]byte{0x00, 0x20}, to...) }, "amount to the program", "", nil},
		{"W12", "the payment one sat short", func(c *heroCase) { c.outs[1].Value-- }, "amount to the program", "", nil},
		{"W13", "the hero output one sat short", func(c *heroCase) { c.outs[0].Value-- }, "hero keeps the rest", "", nil},
		{"W14", "a third output", func(c *heroCase) { c.outs = append(c.outs, vmtest.Output{Script: otherScript}) }, "two outputs", "", nil},
		{"W15", "the payment output dropped", func(c *heroCase) { c.outs = c.outs[:1] }, "two outputs", "", nil},
		{"W16", "a second input", func(c *heroCase) { c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}} }, "one input", "", nil},
		{"W17", "an asset issued onto the payment", func(c *heroCase) { c.groups = asset.Packet{issue(1, 5)} }, "nothing made or destroyed", "", nil},
		{"W18", "a bag asset moved onto the payment", func(c *heroCase) {
			bag := vmtest.Asset{ID: w.bag, Amount: 10}
			c.assets, c.outs[1].Assets = w.heroCoin(serial, bag), []vmtest.Asset{bag}
		}, "hero continues", "", []string{"source assets"}},
		{"W19", "seventeen asset groups", func(c *heroCase) {
			for range 16 {
				c.groups = append(c.groups, issue(1, 1))
			}
		}, "at most 16 asset groups", "", nil},
		{"W20", "a 31-byte program", func(c *heroCase) { c.witness["toProgram"] = to[:31] }, witnessWidth, "", nil},
		{"W21", "seq not advanced", func(c *heroCase) { c.outStates[0] = state0 }, "state", "", nil},
		{"W22", "the owner's signature for this withdrawal under deposit's code", func(c *heroCase) {
			c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, purseDigest(w.worldID, 3, serial, state0[21:25], cat(le(amount, 8), to), p.NotAfter))
		}, "owner signed", "", nil},
		{"W23", "a funder's coin at input 1", func(c *heroCase) {
			c.extra = []vmtest.Input{w.fundIn(t, w.owner.pub, 1000, 0)}
			c.outs[0].Value += 1000
		}, "one input", "one output", nil},
	}
	rows = append(rows, w.ownerRows(t, "W", serial, func(worldID []byte, s int64, seq []byte) []byte {
		return digestFor(worldID, s, seq, amount, to)
	}, clockAt)...)
	rows = append(rows, unused("W-unused", "key", "program", "card", "energy", "t")...)
	w.runPurse(t, start, append(rows, fields("W-field", "seq")...))
}

func TestHeroDeposit(t *testing.T) {
	w, p := loadPurse(t)
	serial := num(t, w.f.Hero.Serial)
	state0 := unhex(t, w.f.Hero.Idle.State)
	start, fund := w.depositStart(t, p)
	digestFor := func(worldID []byte, s int64, seq []byte, a int64, outpoint []byte) []byte {
		return purseDigest(worldID, 3, s, seq, cat(le(a, 8), outpoint), p.NotAfter)
	}
	sign := func(c *heroCase, a int64, outpoint []byte) {
		c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, digestFor(w.worldID, serial, state0[21:25], a, outpoint))
	}
	amount := func(c *heroCase, a int64) {
		c.extra[0].Value, c.outs[0].Value = a, heroValue+a
		sign(c, a, w.fundOutpoint(t, *c))
	}
	stranger := func(c *heroCase) {
		s := serial + 99
		sh := sheet(s, w.stranger.pub, w.stranger.program, bytes.Repeat([]byte{3}, 32), 0, 0, 0)
		st := patch(state0, 0, le(s, 8)...)
		c.serial, c.tree, c.assets = s, s, w.heroCoin(s)
		c.sheets, c.states, c.outSheets, c.outStates = [][]byte{sh}, [][]byte{st}, [][]byte{sh}, [][]byte{advanced(st)}
		c.outs[0] = w.heroOutput(t, s, heroValue+p.Deposit.Amount)
		c.witness["sig"] = vmtest.SignBIP340(t, w.stranger.priv, digestFor(w.worldID, s, st[21:25], p.Deposit.Amount, fund))
	}
	room := int64(carrier + purseCap - heroValue)
	other := sheet(serial+99, w.stranger.pub, w.stranger.program, make([]byte, 32), 0, 0, 0)
	bag := vmtest.Asset{ID: w.bag, Amount: 10}
	rows := []purseRow{
		{"D1", "the owner's deposit of their Fund coin, signed for its outpoint", nil, "", "", nil},
		{"D2", "the owner's signature for another amount", func(c *heroCase) { sign(c, p.Deposit.Amount+1, fund) }, "owner signed", "", nil},
		{"D3", "one sat over the purse cap", func(c *heroCase) { amount(c, room+1) }, "within the purse cap", "", nil},
		{"D4", "exactly at the purse cap", func(c *heroCase) { amount(c, room) }, "", "", nil},
		{"D5", "the hero output one sat short of the sum", func(c *heroCase) { c.outs[0].Value-- }, "purse takes the deposit", "into the hero whole", nil},
		{"D6", "a third input", func(c *heroCase) {
			c.extra = append(c.extra, vmtest.Input{Script: otherScript, Value: 1000})
		}, "two inputs, hero first", "follows a hero", nil},
		{"D7", "no second input", func(c *heroCase) { c.extra = nil }, "two inputs, hero first", "", nil},
		{"D8", "the Fund coin at index 0", func(c *heroCase) { c.lead, c.extra = c.extra, nil }, "two inputs, hero first", "follows a hero", nil},
		{"D9", "two outputs", func(c *heroCase) { c.outs = append(c.outs, vmtest.Output{Script: otherScript}) }, "one output", "one output", nil},
		{"D10", "beside a hero of another owner, signed by that owner", stranger, "", "the funder's hero", nil},
		{"D11", "the Fund's slot names another hero's sheet", func(c *heroCase) {
			c.sheets, c.states = [][]byte{other, c.sheets[0]}, [][]byte{patch(state0, 0, le(serial+99, 8)...), state0}
			setInt(t, c, "slot", 1)
		}, "", "the funder's hero", nil},
		{"D12", "the Fund's slot past the records", func(c *heroCase) {
			c.extra[0] = w.fundIn(t, w.owner.pub, p.Deposit.Amount, 1)
		}, "", "bytes sheet = substr(", nil},
		{"D13", "an asset issued onto the hero", func(c *heroCase) { c.groups = asset.Packet{issue(0, 5)} }, "hero continues", "", []string{"source assets"}},
		{"D14", "the Fund coin's asset burned", func(c *heroCase) { c.extra[0].Assets = []vmtest.Asset{bag} }, "nothing made or destroyed", "every unit onto the hero", nil},
		{"D15", "the Fund coin's asset carried onto the hero", func(c *heroCase) {
			c.extra[0].Assets, c.outs[0].Assets = []vmtest.Asset{bag}, w.heroCoin(serial, bag)
		}, "hero continues", "", []string{"source assets"}},
		{"D16", "seventeen asset groups", func(c *heroCase) { c.extra[0].Assets = w.bags(16) }, "at most 16 asset groups", "at most one asset", nil},
		{"D17", "seq not advanced", func(c *heroCase) { c.outStates[0] = state0 }, "state", "", nil},
		{"D18", "the owner's signature for this deposit under train's code", func(c *heroCase) {
			c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, purseDigest(w.worldID, 4, serial, state0[21:25], cat(le(p.Deposit.Amount, 8), fund), p.NotAfter))
		}, "owner signed", "", nil},
		{"D19", "the owner's signature for another Fund coin of the same amount", func(c *heroCase) {
			c.extra[0].Prev = vmtest.CreatingTx(t, c.extra[0].Instance.PkScript, p.Deposit.Amount, 9)
		}, "owner signed", "", nil},
		{"D20", "a Fund coin at output 1 of its transaction, signed for that outpoint", func(c *heroCase) {
			atSecondOutput(t, c)
			sign(c, p.Deposit.Amount, w.fundOutpoint(t, *c))
		}, "", "", nil},
		{"D21", "a Fund coin at output 1 of its transaction, signed for output 0", func(c *heroCase) {
			atSecondOutput(t, c)
			sign(c, p.Deposit.Amount, patch(w.fundOutpoint(t, *c), 32, 0))
		}, "owner signed", "", nil},
	}
	rows = append(rows, w.ownerRows(t, "D", serial, func(worldID []byte, s int64, seq []byte) []byte {
		return digestFor(worldID, s, seq, p.Deposit.Amount, fund)
	}, clockAt)...)
	rows = append(rows, unused("D-unused", "key", "program", "card", "amount", "toProgram", "energy", "t")...)
	w.runPurse(t, start, append(rows, fields("D-field", "seq")...))
}

func TestHeroTrain(t *testing.T) {
	w, p := loadPurse(t)
	serial := num(t, w.f.Hero.Serial)
	state0 := unhex(t, w.f.Hero.Idle.State)
	at, energy := p.Train.T, p.Train.Energy
	digestFor := func(worldID []byte, s int64, seq []byte, e int64) []byte {
		return purseDigest(worldID, 4, s, seq, le(e, 2), p.NotAfter)
	}
	base := w.purseStart(t, actWitness(t, 4, map[string][]byte{
		"energy": vmtest.ScriptInt(t, energy), "t": vmtest.ScriptInt(t, at),
		"notAfter": vmtest.ScriptInt(t, p.NotAfter), "sig": unhex(t, p.Train.Sig),
	}), []vmtest.Output{w.heroOutput(t, serial, heroValue)}, p.Train.State)
	start := func() heroCase {
		c := base()
		c.clock = at
		return c
	}
	// available units are on the clock at `at`: the energy clock sits that many units and 359 s back.
	charge := func(c *heroCase, available, requested int64) {
		c.states[0] = patch(c.states[0], 12, le(at-360*available-359, 4)...)
		setInt(t, c, "energy", requested)
		c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, digestFor(w.worldID, serial, state0[21:25], requested))
		c.outStates[0] = trainedState(c.states[0], at, requested)
	}
	xp := func(c *heroCase, v int64) {
		c.states[0] = patch(c.states[0], 8, le(v, 4)...)
		c.outStates[0] = trainedState(c.states[0], at, energy)
	}
	second := func(c *heroCase) { c.outs = append(c.outs, vmtest.Output{Script: otherScript}) }
	rows := []purseRow{
		{"TR1", "fixture's training of seven energy at full charge", nil, "", "", nil},
		{"TR2", "the owner's signature for another energy", func(c *heroCase) {
			c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, digestFor(w.worldID, serial, state0[21:25], energy+1))
		}, "owner signed", "", nil},
		{"TR3", "energy 0", func(c *heroCase) { charge(c, 100, 0) }, "energy at least 1", "", nil},
		{"TR4", "a negative energy", func(c *heroCase) { setInt(t, c, "energy", -1) }, "energy at least 1", "", nil},
		{"TR5", "one more than the mid-recharge balance", func(c *heroCase) { charge(c, 7, 8) }, "enough energy", "", nil},
		{"TR6", "exactly the mid-recharge balance", func(c *heroCase) { charge(c, 7, 7) }, "", "", nil},
		{"TR7", "one more than a full charge", func(c *heroCase) { charge(c, 100, 101) }, "enough energy", "", nil},
		{"TR8", "exactly a full charge", func(c *heroCase) { charge(c, 100, 100) }, "", "", nil},
		{"TR9", "energy past two bytes", func(c *heroCase) { setInt(t, c, "energy", 1<<16) }, "unsigned field fits", "", nil},
		{"TR10", "t one second ahead of the clock", func(c *heroCase) { c.clock = at - 1 }, "t not in the future", "", nil},
		{"TR11", "t thirty seconds behind the clock", func(c *heroCase) { c.clock = at + 30 }, "t not stale", "", nil},
		{"TR12", "t twenty-nine seconds behind the clock", func(c *heroCase) { c.clock = at + 29 }, "", "", nil},
		{"TR13", "experience would pass four bytes", func(c *heroCase) { xp(c, 1<<32-energy*10) }, "unsigned field fits", "", nil},
		{"TR14", "experience reaches 2^32-1", func(c *heroCase) { xp(c, 1<<32-1-energy*10) }, "", "", nil},
		{"TR15", "experience not raised", func(c *heroCase) { c.outStates[0] = patch(c.outStates[0], 8, state0[8:12]...) }, "state", "", nil},
		{"TR16", "the energy clock not advanced", func(c *heroCase) { c.outStates[0] = patch(c.outStates[0], 12, state0[12:16]...) }, "state", "", nil},
		{"TR17", "seq not advanced", func(c *heroCase) { c.outStates[0] = patch(c.outStates[0], 21, state0[21:25]...) }, "state", "", nil},
		{"TR18", "the hero output one sat short", func(c *heroCase) { c.outs[0].Value-- }, "hero continues", "", []string{"source value"}},
		{"TR19", "a second input", func(c *heroCase) { c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}} }, "one input", "", nil},
		{"TR20", "an asset issued to a second output", func(c *heroCase) {
			second(c)
			c.groups = asset.Packet{issue(1, 5)}
		}, "nothing made or destroyed", "", nil},
		{"TR21", "seventeen asset groups", func(c *heroCase) {
			second(c)
			for range 16 {
				c.groups = append(c.groups, issue(1, 1))
			}
		}, "at most 16 asset groups", "", nil},
		{"TR22", "the owner's signature for this training under bump's code", func(c *heroCase) {
			c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, purseDigest(w.worldID, 5, serial, state0[21:25], le(energy, 2), p.NotAfter))
		}, "owner signed", "", nil},
		{"TR23", "a funder's coin at input 1, its value into the hero", func(c *heroCase) {
			c.extra = []vmtest.Input{w.fundIn(t, w.owner.pub, 1000, 0)}
			c.outs[0].Value += 1000
		}, "one input", "", nil},
	}
	rows = append(rows, w.ownerRows(t, "TR", serial, func(worldID []byte, s int64, seq []byte) []byte {
		return digestFor(worldID, s, seq, energy)
	}, func(c *heroCase, clock int64) {
		c.clock = clock
		setInt(t, c, "t", clock)
		c.outStates[0] = trainedState(c.states[0], clock, energy)
	})...)
	rows = append(rows, unused("TR-unused", "key", "program", "card", "amount", "toProgram")...)
	w.runPurse(t, start, append(rows, fields("TR-field", "xp", "energyAt", "seq")...))
}

func TestHeroBump(t *testing.T) {
	w, p := loadPurse(t)
	serial := num(t, w.f.Hero.Serial)
	state0 := unhex(t, w.f.Hero.Idle.State)
	start := w.purseStart(t, actWitness(t, 5, map[string][]byte{
		"notAfter": vmtest.ScriptInt(t, p.NotAfter), "sig": unhex(t, p.Bump.Sig),
	}), []vmtest.Output{w.heroOutput(t, serial, heroValue)}, p.Bump.State)
	second := func(c *heroCase) { c.outs = append(c.outs, vmtest.Output{Script: otherScript}) }
	signedAs := func(code int64) func(*heroCase) {
		return func(c *heroCase) {
			setInt(t, c, "code", code)
			c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, purseDigest(w.worldID, byte(code), serial, state0[21:25], nil, p.NotAfter))
		}
	}
	rows := []purseRow{
		{"B1", "fixture's bump", nil, "", "", nil},
		{"B2", "epoch 65535 cannot advance", func(c *heroCase) { c.states[0] = patch(c.states[0], 25, 0xff, 0xff) }, "counter full", "", nil},
		{"B3", "epoch 65534 advances to 65535", func(c *heroCase) {
			c.states[0] = patch(c.states[0], 25, 0xfe, 0xff)
			c.outStates[0] = patch(c.outStates[0], 25, 0xff, 0xff)
		}, "", "", nil},
		{"B4", "epoch not advanced", func(c *heroCase) { c.outStates[0] = patch(c.outStates[0], 25, state0[25:27]...) }, "state", "", nil},
		{"B5", "seq not advanced", func(c *heroCase) { c.outStates[0] = patch(c.outStates[0], 21, state0[21:25]...) }, "state", "", nil},
		{"B6", "the hero output one sat short", func(c *heroCase) { c.outs[0].Value-- }, "hero continues", "", []string{"source value"}},
		{"B7", "a second input", func(c *heroCase) { c.extra = []vmtest.Input{{Script: otherScript, Value: 1000}} }, "one input", "", nil},
		{"B8", "an asset issued to a second output", func(c *heroCase) {
			second(c)
			c.groups = asset.Packet{issue(1, 5)}
		}, "nothing made or destroyed", "", nil},
		{"B9", "seventeen asset groups", func(c *heroCase) {
			second(c)
			for range 16 {
				c.groups = append(c.groups, issue(1, 1))
			}
		}, "at most 16 asset groups", "", nil},
		{"B10", "the owner's signature for this bump under transfer's code", func(c *heroCase) {
			c.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv, purseDigest(w.worldID, 1, serial, state0[21:25], nil, p.NotAfter))
		}, "owner signed", "", nil},
		{"B11", "a funder's coin at input 1, its value into the hero", func(c *heroCase) {
			c.extra = []vmtest.Input{w.fundIn(t, w.owner.pub, 1000, 0)}
			c.outs[0].Value += 1000
		}, "one input", "", nil},
		{"B12", "code 0, signed by the owner", signedAs(0), "an action with a branch", "", nil},
		{"B13", "code 8, attest's, signed by the owner", signedAs(8), "an action with a branch", "", nil},
		{"B14", "code 255, signed by the owner", signedAs(255), "an action with a branch", "", nil},
		{"B15", "code 5 in a non-minimal push", func(c *heroCase) { c.witness["code"] = []byte{5, 0} }, "if (code == TRANSFER)", "", nil},
	}
	rows = append(rows, w.ownerRows(t, "B", serial, func(worldID []byte, s int64, seq []byte) []byte {
		return purseDigest(worldID, 5, s, seq, nil, p.NotAfter)
	}, clockAt)...)
	rows = append(rows, unused("B-unused", "key", "program", "card", "amount", "toProgram", "energy", "t")...)
	w.runPurse(t, start, append(rows, fields("B-field", "seq", "epoch")...))
}

func TestFundCancel(t *testing.T) {
	w, _ := loadPurse(t)
	w.runSigned(t, func() signedCase {
		return signedCase{
			inst: w.fundTree(t, w.owner.pub), art: fundArt, fn: "cancel", value: 7000,
			witness: map[string][]byte{"sig": {}}, signer: w.owner.priv, clock: now,
			outs: []vmtest.Output{{Script: p2tr(w.owner.program), Value: 7000}},
		}
	}, []signedRow{
		{"FC1", "the owner's signature", nil, "", nil},
		{"FC2", "another key", func(c *signedCase) { c.signer = w.stranger.priv }, "owner", nil},
	})
}

func TestFundExit(t *testing.T) {
	w, _ := loadPurse(t)
	delay, err := arklib.BIP68Sequence(vmtest.ExitDelay)
	if err != nil {
		t.Fatal(err)
	}
	inst := w.fundTree(t, w.owner.pub)
	leaf := inst.Leaves["exit"]
	tapLeaf := txscript.NewTapLeaf(leaf.LeafVersion, leaf.Script)
	prev := vmtest.CreatingTx(t, inst.PkScript, 7000, 0)
	coin := prev.TxOut[0]
	fetcher := txscript.NewCannedPrevOutputFetcher(coin.PkScript, coin.Value)
	exit := func(t *testing.T, sequence uint32, signer *btcec.PrivateKey) error {
		tx := wire.NewMsgTx(2)
		tx.AddTxIn(&wire.TxIn{PreviousOutPoint: wire.OutPoint{Hash: prev.TxHash()}, Sequence: sequence})
		tx.AddTxOut(&wire.TxOut{Value: coin.Value - 500, PkScript: p2tr(w.owner.program)})
		hashes := txscript.NewTxSigHashes(tx, fetcher)
		sig, err := txscript.RawTxInTapscriptSignature(tx, hashes, 0, coin.Value, coin.PkScript, tapLeaf, txscript.SigHashDefault, signer)
		if err != nil {
			t.Fatal(err)
		}
		tx.TxIn[0].Witness = wire.TxWitness{sig, leaf.Script, leaf.ControlBlock}
		engine, err := txscript.NewEngine(coin.PkScript, tx, 0, txscript.StandardVerifyFlags, nil, hashes, coin.Value, fetcher)
		if err != nil {
			t.Fatal(err)
		}
		return engine.Execute()
	}
	if err := exit(t, delay, w.owner.priv); err != nil {
		t.Fatalf("FX1 the owner after the exit delay: %v", err)
	}
	for _, row := range []struct {
		id, name string
		sequence uint32
		signer   *btcec.PrivateKey
		want     txscript.ErrorCode
	}{
		{"FX2", "one before the exit delay", delay - 1, w.owner.priv, txscript.ErrUnsatisfiedLockTime},
		{"FX3", "another key after the exit delay", delay, w.stranger.priv, txscript.ErrNullFail},
	} {
		t.Run(row.id+" "+row.name, func(t *testing.T) {
			if err := exit(t, row.sequence, row.signer); !txscript.IsErrorCode(err, row.want) {
				t.Fatalf("wanted %s, got %v", row.want, err)
			}
		})
	}
}

func TestFundScriptSizes(t *testing.T) {
	w, _ := loadPurse(t)
	inst := w.fundTree(t, w.owner.pub)
	for fn, script := range inst.Scripts {
		t.Logf("SIZE Fund.%s %d bytes", fn, len(script))
	}
	t.Logf("SIZE Fund.exit leaf %d bytes", len(inst.Leaves["exit"].Script))
}

func TestPurseFixtureAgreement(t *testing.T) {
	w, p := loadPurse(t)
	serial := num(t, w.f.Hero.Serial)
	idle := unhex(t, w.f.Hero.Idle.State)
	seq := idle[21:25]
	if !bytes.Equal(unhex(t, p.Withdraw.ToProgram), w.receiver.program) {
		t.Fatal("withdrawal pays another program than the receiver's")
	}
	for _, c := range []struct {
		name          string
		step          signedStep
		digest, state []byte
	}{
		{"withdraw", p.Withdraw.signedStep, purseDigest(w.worldID, 2, serial, seq, cat(le(p.Withdraw.Amount, 8), w.receiver.program), p.NotAfter), advanced(idle)},
		{"deposit", p.Deposit.signedStep, purseDigest(w.worldID, 3, serial, seq, cat(le(p.Deposit.Amount, 8), unhex(t, p.Fund.Txid), le(p.Fund.Vout, 4)), p.NotAfter), advanced(idle)},
		{"train", p.Train.signedStep, purseDigest(w.worldID, 4, serial, seq, le(p.Train.Energy, 2), p.NotAfter), trainedState(idle, p.Train.T, p.Train.Energy)},
		{"bump", p.Bump, purseDigest(w.worldID, 5, serial, seq, nil, p.NotAfter), advanced(patch(idle, 25, le(int64(binary.LittleEndian.Uint16(idle[25:27]))+1, 2)...))},
	} {
		if !bytes.Equal(c.digest, unhex(t, c.step.Digest)) {
			t.Fatalf("%s digest %x, fixture %s", c.name, c.digest, c.step.Digest)
		}
		sig, err := schnorr.ParseSignature(unhex(t, c.step.Sig))
		if err != nil {
			t.Fatal(err)
		}
		key, err := schnorr.ParsePubKey(w.owner.pub)
		if err != nil || !sig.Verify(c.digest, key) {
			t.Fatalf("%s: the owner's signature does not verify: %v", c.name, err)
		}
		if !bytes.Equal(c.state, unhex(t, c.step.State)) {
			t.Fatalf("%s state %x, fixture %s", c.name, c.state, c.step.State)
		}
	}
}
