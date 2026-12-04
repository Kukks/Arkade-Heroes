package vm

import (
	"bytes"
	"testing"

	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/btcec/v2/schnorr"
	"github.com/btcsuite/btcd/chainhash/v2"
)

func TestFixtureAgreement(t *testing.T) {
	w := load(t)
	f := w.f
	serial := num(t, f.Hero.Serial)
	notAfter := num(t, f.Transfer.NotAfter)
	got := w.transferDigest(w.worldID, serial, 5, w.receiver.pub, w.receiver.program, notAfter)
	if !bytes.Equal(got, unhex(t, f.Transfer.Digest)) {
		t.Fatalf("transfer digest %x, fixture %x", got, f.Transfer.Digest)
	}
	verify := func(name string, sig, key, msg []byte) {
		parsed, err := schnorr.ParseSignature(sig)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		pub, err := schnorr.ParsePubKey(key)
		if err != nil || !parsed.Verify(msg, pub) {
			t.Fatalf("%s does not verify: %v", name, err)
		}
	}
	verify("owner's transfer signature", unhex(t, f.Transfer.OwnerSig), w.owner.pub, got)
	verify("receiver's card", unhex(t, f.Transfer.Card), w.receiver.pub, digest(2, w.worldID, w.receiver.program))
	verify("buyer's card", unhex(t, f.Summon.Card), w.buyer.pub, digest(2, w.worldID, w.buyer.program))

	idleSheet, idleState := unhex(t, f.Hero.Idle.Sheet), unhex(t, f.Hero.Idle.State)
	if want := cat(le(serial, 8), w.receiver.pub, w.receiver.program, idleSheet[72:]); !bytes.Equal(want, unhex(t, f.Transfer.Next.Sheet)) {
		t.Fatalf("transferred sheet differs")
	}
	if want := cat(idleState[:21], le(6, 4), le(3, 2), idleState[27:]); !bytes.Equal(want, unhex(t, f.Transfer.Next.State)) {
		t.Fatalf("transferred state differs")
	}

	round := f.Beacon.Round
	if !bytes.Equal(eggSheet(serial, w.owner.pub, w.owner.program), unhex(t, f.Hatch.Egg.Sheet)) ||
		!bytes.Equal(eggState(serial, round), unhex(t, f.Hatch.Egg.State)) {
		t.Fatal("egg records differ from the fixture's hatch egg")
	}
	summoned := num(t, f.Summon.Serial)
	if summoned != base+num(t, f.Summon.LaneID)*base+num(t, f.Summon.SeqSupply)-num(t, f.Summon.SeqNow) {
		t.Fatalf("fixture serial %d is not the lane's next serial", summoned)
	}
	if !bytes.Equal(eggSheet(summoned, w.buyer.pub, w.buyer.program), unhex(t, f.Summon.Egg.Sheet)) ||
		!bytes.Equal(eggState(summoned, num(t, f.Summon.Round)), unhex(t, f.Summon.Egg.State)) {
		t.Fatal("egg records differ from the fixture's summoned egg")
	}
	sig := unhex(t, f.Beacon.Signature)
	seed := chainhash.HashB(cat(sig, le(serial, 8)))
	next := unhex(t, f.Hatch.Next.Sheet)
	if !bytes.Equal(seed, unhex(t, f.Hatch.Seed)) || !bytes.Equal(next[72:104], genomeOf(sig, serial)) {
		t.Fatal("hatch seed or genome differs from the fixture")
	}
	if !bytes.Equal(patch(unhex(t, f.Hatch.Egg.State), 31, 0), unhex(t, f.Hatch.Next.State)) {
		t.Fatal("hatching changes more than the mode byte")
	}
	for i, b := range next[72:104] {
		if b >= 52 {
			t.Fatalf("genome byte %d is %d", i, b)
		}
	}
}

// TestLaneConstants derives the lane's Hero constants from several serials' trees and
// re-derives each tree's output key from them, as summon does.
func TestLaneConstants(t *testing.T) {
	w := load(t)
	serials := []int64{base, base + 7, num(t, w.f.Summon.Serial), base + 3*base + 999, 2*base - 1}
	want := w.laneConstants(t, serials[0])
	t.Logf("heroKey %x, heroSiblings %d B, heroLeafPre %x, heroLeafSuf %x", want["heroKey"], len(want["heroSiblings"]), want["heroLeafPre"], want["heroLeafSuf"])
	for _, serial := range serials {
		got := w.laneConstants(t, serial)
		for name, value := range want {
			if !bytes.Equal(got[name], value) {
				t.Fatalf("serial %d: %s %x differs from %x", serial, name, got[name], value)
			}
		}
		node := chainhash.TaggedHash(chainhash.TagTapLeaf, cat(want["heroLeafPre"], le(serial, 32), want["heroLeafSuf"]))[:]
		for i := 0; i < len(want["heroSiblings"]); i += 32 {
			a, b := node, want["heroSiblings"][i:i+32]
			if bytes.Compare(a, b) > 0 {
				a, b = b, a
			}
			node = chainhash.TaggedHash(chainhash.TagTapBranch, a, b)[:]
		}
		tweak := chainhash.TaggedHash(chainhash.TagTapTweak, want["heroKey"], node)
		var k btcec.ModNScalar
		k.SetByteSlice(tweak[:])
		internal, err := schnorr.ParsePubKey(want["heroKey"])
		if err != nil {
			t.Fatal(err)
		}
		var p, kg, q btcec.JacobianPoint
		internal.AsJacobian(&p)
		btcec.ScalarBaseMultNonConst(&k, &kg)
		btcec.AddNonConst(&p, &kg, &q)
		q.ToAffine()
		output := btcec.NewPublicKey(&q.X, &q.Y).SerializeCompressed()
		tree := w.heroTree(t, serial)
		if !bytes.Equal(output[1:], tree.PkScript[2:]) || output[0] != tree.Parity() {
			t.Fatalf("serial %d: constants give %x, tree is %x parity %x", serial, output, tree.PkScript[2:], tree.Parity())
		}
	}
}

func TestScriptSizes(t *testing.T) {
	w := load(t)
	for name, inst := range map[string]map[string][]byte{
		"Hero": w.heroTree(t, base).Scripts, "MintLane": w.lane(t, 3, 1000).Scripts,
		"Offer": w.offer.Scripts, "GenesisVault": w.vault.Scripts,
	} {
		for fn, script := range inst {
			t.Logf("SIZE %s.%s %d bytes", name, fn, len(script))
		}
	}
	for name, leaf := range map[string][]byte{"Hero.tag": w.heroTree(t, base).Leaves["tag"].Script, "Offer.exit": w.offer.Leaves["exit"].Script} {
		t.Logf("SIZE %s leaf %d bytes", name, len(leaf))
	}
}
