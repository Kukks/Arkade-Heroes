package vm

import (
	"bytes"
	"encoding/binary"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
)

type sessionKit struct {
	w                           *world
	f                           sessionFixture
	a, b, deadline              int64
	sa, sb, idleA, solo, pa, pb []byte
	module                      *vmtest.Instance
	lead                        vmtest.Input
}

type kitRow struct {
	id, name string
	c        heroCase
	want     string
}

func loadKit(t *testing.T) sessionKit {
	w := load(t)
	f := w.f.Sessions
	s := sessionKit{w: w, f: f, a: num(t, w.f.Hero.Serial), b: num(t, f.Pair.Serial), deadline: f.T + f.Terms.Length}
	s.sa, s.sb, s.idleA = unhex(t, f.Idle.Sheet), unhex(t, f.Pair.Idle.Sheet), unhex(t, f.Idle.State)
	s.module = vmtest.Tree(t, vmtest.Compile(t, "../contracts/rigged.ark"), nil, w.server, w.emu.PubKey())
	program := s.module.PkScript[2:]
	s.solo = patch(unhex(t, f.Entry.State), 40, program...)
	s.pa = patch(unhex(t, f.Pair.OrderState), 40, program...)
	s.pb = patch(unhex(t, f.Pair.AcceptState), 40, program...)
	s.lead = vmtest.Input{Instance: s.module, Function: "step", Value: laneValue}
	return s
}

func kitCounter(st []byte, at int) int64 { return int64(binary.LittleEndian.Uint32(st[at : at+4])) }

func kitEntered(st []byte, at, energy int64, seq, nonce, module, sid, partner []byte, floor, death, length int64) []byte {
	ea := max(kitCounter(st, 12), at-100*360) + energy*360
	return cat(st[:8], le(kitCounter(st, 8)+energy*10, 4), le(ea, 4), st[16:21], seq, st[25:27], nonce, []byte{2}, st[32:40],
		module, sid, partner, le(floor, 8), le(death, 1), le(at, 4), le(at+length, 4), le(energy, 2))
}

func kitObeyWitness(t *testing.T, partnerIndex int64) map[string][]byte {
	return map[string][]byte{
		"partnerIndex": vmtest.ScriptInt(t, partnerIndex), "slot": vmtest.ScriptInt(t, 0), "partnerSlot": vmtest.ScriptInt(t, 0),
	}
}

func (s sessionKit) heroIn(t *testing.T, serial, partnerIndex int64, sh, st []byte) vmtest.Input {
	return vmtest.Input{Instance: s.w.heroTree(t, serial), Function: "obey", Value: heroValue, Assets: s.w.heroCoin(serial),
		Packets: packets([][]byte{sh}, [][]byte{st}, nil), Witness: s.w.heroArt.Witness(t, "obey", kitObeyWitness(t, partnerIndex))}
}

func (s sessionKit) soloStep(t *testing.T) heroCase {
	return heroCase{
		fn: "obey", serial: s.a, tree: s.a, assets: s.w.heroCoin(s.a), clock: s.f.T + 1,
		sheets: [][]byte{s.sa}, states: [][]byte{s.solo}, witness: kitObeyWitness(t, 0), lead: []vmtest.Input{s.lead},
		outs:      []vmtest.Output{{Script: s.module.PkScript, Value: laneValue}, s.w.heroOutput(t, s.a, heroValue)},
		outSheets: [][]byte{s.sa}, outStates: [][]byte{s.solo},
	}
}

func (s sessionKit) pairStep(t *testing.T, outA, outB []byte) heroCase {
	c := s.soloStep(t)
	c.states, c.witness = [][]byte{s.pa}, kitObeyWitness(t, 2)
	c.extra = []vmtest.Input{s.heroIn(t, s.b, 1, s.sb, s.pb)}
	c.outs = append(c.outs, s.w.heroOutput(t, s.b, heroValue))
	c.outSheets, c.outStates = [][]byte{s.sa, s.sb}, [][]byte{outA, outB}
	return c
}

func (s sessionKit) renewal(t *testing.T, state []byte, clock, expiry int64) heroCase {
	return heroCase{
		fn: "renew", serial: s.a, tree: s.a, assets: s.w.heroCoin(s.a), sheets: [][]byte{s.sa}, states: [][]byte{state},
		witness: map[string][]byte{"sig": {}}, signer: s.w.owner.priv, proof: true, message: register, clock: clock, expiry: expiry,
		outs: []vmtest.Output{s.w.heroOutput(t, s.a, heroValue)}, outSheets: [][]byte{s.sa}, outStates: [][]byte{state},
	}
}

func (s sessionKit) abortion(t *testing.T, serial int64, sh, st, cleared []byte, clock, expiry int64) heroCase {
	return heroCase{
		fn: "abort", serial: serial, tree: serial, assets: s.w.heroCoin(serial), clock: clock, expiry: expiry,
		sheets: [][]byte{sh}, states: [][]byte{st}, witness: map[string][]byte{"slot": vmtest.ScriptInt(t, 0)},
		outs: []vmtest.Output{s.w.heroOutput(t, serial, heroValue)}, outSheets: [][]byte{sh}, outStates: [][]byte{cleared},
	}
}

// entry is a solo enter of st at clock at; its digest is signed by owner over signedSeq.
func (s sessionKit) entry(t *testing.T, serial int64, owner party, sh, st []byte, p sessionTerms, at, notAfter, signedSeq int64) heroCase {
	witness := p.witness(t, at)
	witness["notAfter"] = vmtest.ScriptInt(t, notAfter)
	witness["sig"] = vmtest.SignBIP340(t, owner.priv,
		digest(0, s.w.worldID, []byte{0x10}, le(serial, 8), le(signedSeq, 4), p.body(t), le(notAfter, 5)))
	nonce := le(kitCounter(st, 27)+1, 4)
	out := kitEntered(st, at, p.Energy, le(kitCounter(st, 21)+1, 4), nonce, unhex(t, p.Module), cat(le(serial, 8), nonce),
		make([]byte, 8), heroValue-p.Stake, p.Death, p.Length)
	return heroCase{
		fn: "enter", serial: serial, tree: serial, assets: s.w.heroCoin(serial), clock: at, expiry: at + 86_016,
		sheets: [][]byte{sh}, states: [][]byte{st}, witness: witness,
		outs:      []vmtest.Output{s.w.heroOutput(t, serial, heroValue)},
		outSheets: [][]byte{sh}, outStates: [][]byte{out},
		outRolls: [][]byte{cat(le(serial, 8), []byte{0, 0}, unhex(t, p.Terms), make([]byte, 54))},
	}
}

func (s sessionKit) transfer(t *testing.T, serial int64, owner, to party, sh, st []byte, signedSeq int64) heroCase {
	w := s.w
	notAfter := num(t, w.f.Transfer.NotAfter)
	epoch := int64(binary.LittleEndian.Uint16(st[25:27]))
	return heroCase{
		fn: "act", serial: serial, tree: serial, assets: w.heroCoin(serial), clock: s.deadline + 100,
		sheets: [][]byte{sh}, states: [][]byte{st},
		witness: actWitness(t, 1, map[string][]byte{
			"key": to.pub, "program": to.program, "card": w.card(t, to, to.program),
			"notAfter": vmtest.ScriptInt(t, notAfter),
			"sig":      vmtest.SignBIP340(t, owner.priv, w.transferDigest(w.worldID, serial, uint32(signedSeq), to.pub, to.program, notAfter)),
		}),
		outs:      []vmtest.Output{w.heroOutput(t, serial, heroValue)},
		outSheets: [][]byte{cat(sh[:8], to.pub, to.program, sh[72:])},
		outStates: [][]byte{cat(st[:21], le(kitCounter(st, 21)+1, 4), le(epoch+1, 2), st[27:])},
	}
}

func (s sessionKit) rows(t *testing.T, rows []kitRow) {
	for _, r := range rows {
		t.Run(r.id+" "+r.name, func(t *testing.T) {
			ptx, vin := s.w.buildHero(t, r.c)
			s.w.check(t, r.id, ptx, r.c.clock, r.c.expiry, r.c.message, verdict{s.w.heroTree(t, r.c.tree), r.c.fn, vin, r.want, nil})
		})
	}
}

func (s sessionKit) pairRow(t *testing.T, id, name string, c heroCase) {
	t.Run(id+" "+name, func(t *testing.T) {
		ptx, vin := s.w.buildHero(t, c)
		s.w.check(t, id, ptx, c.clock, c.expiry, c.message, verdict{s.module, "step", 0, "", nil},
			verdict{s.w.heroTree(t, s.a), "obey", vin, "", nil}, verdict{s.w.heroTree(t, s.b), "obey", vin + 1, "", nil})
	})
}

// A step's outputs take the earliest expiry among its inputs, so a lead coin expiring at e
// before the deadline leaves the hero expiring at e; these rows run the hero at that expiry.
func TestSessionLeadShortensExpiry(t *testing.T) {
	s := loadKit(t)
	e := s.deadline - 1
	cleared := unhex(t, s.f.Entry.Cleared)
	x1, x2 := s.soloStep(t), s.pairStep(t, s.pa, s.pb)
	x1.expiry, x2.expiry = e, e
	s.rows(t, []kitRow{{"X1", "solo step on a coin expiring before the deadline", x1, ""}})
	s.pairRow(t, "X2", "pair step on coins expiring before the deadline", x2)
	s.rows(t, []kitRow{
		{"X3a", "owner renews the stepped coin right after the step", s.renewal(t, s.solo, s.f.T+2, e), "not in a session"},
		{"X3b", "owner renews it in its last second", s.renewal(t, s.solo, e-1, e), "not in a session"},
		{"X4", "anyone aborts it in its last second", s.abortion(t, s.a, s.sa, s.solo, cleared, e-1, e), ""},
		{"X4b", "anyone aborts it once it is due for renewal", s.abortion(t, s.a, s.sa, s.solo, cleared, e-heroRenewWindow, e), ""},
		{"X4c", "one second before it is due for renewal", s.abortion(t, s.a, s.sa, s.solo, cleared, e-heroRenewWindow-1, e), "deadline passed or renewal due"},
		{"X4d", "a coin that kept its entry expiry, one second before the deadline", s.abortion(t, s.a, s.sa, s.solo, cleared, s.deadline-1, s.f.T+86_016), "deadline passed or renewal due"},
		{"X5", "the coin renews in its last second once it is cleared", s.renewal(t, cleared, e-1, e), ""},
	})
}

func TestSessionPairAdvancesOrdererSeq(t *testing.T) {
	s := loadKit(t)
	w, f := s.w, s.f
	orderCleared, acceptCleared := unhex(t, f.Pair.OrderCleared), unhex(t, f.Pair.AcceptCleared)
	if got := kitCounter(orderCleared, 21); got != kitCounter(s.idleA, 21)+1 {
		t.Fatalf("orderer seq after a pair session: %d, want %d", got, kitCounter(s.idleA, 21)+1)
	}
	later, notAfter := s.deadline+100, f.T+86_400
	y1 := s.entry(t, s.a, w.owner, s.sa, orderCleared, f.Terms, f.T, f.NotAfter, 5)
	y1.witness["sig"], y1.clock = unhex(t, f.Entry.Sig), f.T+2
	fixtureSig := func(c heroCase) heroCase {
		c.witness["sig"], c.witness["card"] = unhex(t, w.f.Transfer.OwnerSig), unhex(t, w.f.Transfer.Card)
		return c
	}
	s.rows(t, []kitRow{
		{"Y1", "orderer's entry signature from before its pair session", y1, "owner signed the entry"},
		{"Y1b", "orderer's day-long entry signed before its pair session, used after it", s.entry(t, s.a, w.owner, s.sa, orderCleared, f.Terms, later, notAfter, 5), "owner signed the entry"},
		{"Y1c", "orderer's entry signed at its current seq", s.entry(t, s.a, w.owner, s.sa, orderCleared, f.Terms, later, notAfter, 6), ""},
		{"Y2", "acceptor's entry signed before its pair session", s.entry(t, s.b, w.receiver, s.sb, acceptCleared, f.Terms, later, notAfter, 12), "owner signed the entry"},
		{"Y2b", "acceptor's entry signed at its current seq", s.entry(t, s.b, w.receiver, s.sb, acceptCleared, f.Terms, later, notAfter, 13), ""},
		{"Y3", "orderer's transfer signed before its pair session", fixtureSig(s.transfer(t, s.a, w.owner, w.receiver, s.sa, orderCleared, 5)), "owner signed the transfer"},
		{"Y3b", "a transfer signed before a solo session", fixtureSig(s.transfer(t, s.a, w.owner, w.receiver, s.sa, unhex(t, f.Entry.Cleared), 5)), "owner signed the transfer"},
	})
}

func TestSessionBounds(t *testing.T) {
	s := loadKit(t)
	w, f := s.w, s.f
	if got := s.entry(t, s.a, w.owner, s.sa, s.idleA, f.Terms, f.T, f.NotAfter, 5).outStates[0]; !bytes.Equal(got, unhex(t, f.Entry.State)) {
		t.Fatalf("kitEntered differs from the fixture's entered state: %x", got)
	}
	orderCleared := unhex(t, f.Pair.OrderCleared)
	s.pairRow(t, "Z1", "pair step clears one hero and keeps the other", s.pairStep(t, orderCleared, s.pb))
	z2 := heroCase{
		fn: "obey", serial: s.b, tree: s.b, assets: w.heroCoin(s.b), clock: f.T + 2,
		sheets: [][]byte{s.sb}, states: [][]byte{s.pb}, witness: kitObeyWitness(t, 2), lead: []vmtest.Input{s.lead},
		extra:     []vmtest.Input{s.heroIn(t, s.a, 1, s.sa, orderCleared)},
		outs:      []vmtest.Output{{Script: s.module.PkScript, Value: laneValue}, w.heroOutput(t, s.b, heroValue), w.heroOutput(t, s.a, heroValue)},
		outSheets: [][]byte{s.sb, s.sa}, outStates: [][]byte{s.pb, orderCleared},
	}
	other := base + 77
	z4 := s.entry(t, other, w.owner, patch(s.sa, 0, le(other, 8)...), patch(s.idleA, 0, le(other, 8)...), f.Terms, f.T, f.NotAfter, 5)
	z4.witness["sig"] = unhex(t, f.Entry.Sig)
	z5 := s.entry(t, s.a, w.owner, s.sa, s.idleA, f.Terms, f.T, f.NotAfter, 5)
	z5.witness["sig"] = vmtest.SignBIP340(t, w.owner.priv,
		digest(0, bytes.Repeat([]byte{0xee}, 32), []byte{0x10}, le(s.a, 8), le(5, 4), f.Terms.body(t), le(f.NotAfter, 5)))
	lower, none, most := f.Terms, f.Terms, f.Terms
	lower.Stake, none.Energy, most.Energy = 400, 0, 65535
	z6 := s.entry(t, s.a, w.owner, s.sa, s.idleA, lower, f.T, f.NotAfter, 5)
	z6.witness["sig"] = unhex(t, f.Entry.Sig)
	ahead := patch(s.idleA, 12, le(f.T+1, 4)...)
	s.rows(t, []kitRow{
		{"Z2", "partner steps alone beside the hero a step cleared", z2, "partner same session id"},
		{"Z3", "that partner is aborted at the deadline", s.abortion(t, s.b, s.sb, s.pb, unhex(t, f.Pair.AcceptCleared), s.deadline, f.T+86_016), ""},
		{"Z4", "entry signature moved to another hero of the same owner", z4, "owner signed the entry"},
		{"Z5", "entry signed for another world", z5, "owner signed the entry"},
		{"Z6", "stake lowered without a new signature", z6, "owner signed the entry"},
		{"Z7", "energy zero", s.entry(t, s.a, w.owner, s.sa, s.idleA, none, f.T, f.NotAfter, 5), ""},
		{"Z8", "energy zero with the energy clock one second ahead", s.entry(t, s.a, w.owner, s.sa, ahead, none, f.T, f.NotAfter, 5), "enough energy"},
		{"Z9", "largest energy", s.entry(t, s.a, w.owner, s.sa, s.idleA, most, f.T, f.NotAfter, 5), "enough energy"},
	})
}
