package vmtest_test

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"strings"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/arkade-os/arkd/pkg/ark-lib/extension"
	"github.com/arkade-os/emulator/pkg/arkade"
	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/btcec/v2/schnorr"
	"github.com/btcsuite/btcd/chainhash/v2"
	"github.com/btcsuite/btcd/psbt/v2"
	"github.com/btcsuite/btcd/txscript/v2"
	"github.com/btcsuite/btcd/wire/v2"
)

var (
	serverKey   = vmtest.FixedPrivateKey(1).PubKey()
	emulatorKey = vmtest.FixedPrivateKey(2)
	otherScript = append([]byte{0x51, 0x20}, bytes.Repeat([]byte{7}, 32)...)
	token       = asset.AssetId{Txid: chainhash.Hash{1}, Index: 0}
	control     = asset.AssetId{Txid: chainhash.Hash{2}, Index: 1}
)

const now = 4_000_000_000

func packet(kind uint8, data string) extension.Packet {
	return extension.UnknownPacket{PacketType: kind, Data: []byte(data)}
}

func TestPackets(t *testing.T) {
	contract := vmtest.Compile(t, "testdata/packets.ark")
	instance := vmtest.Instantiate(t, contract, []string{"relay"}, nil, serverKey, emulatorKey.PubKey())
	for _, tc := range []struct {
		name            string
		spent, spending []extension.Packet
		wantErr         string
	}{
		{"relayed", []extension.Packet{packet(72, "abc")}, []extension.Packet{packet(72, "abc"), packet(73, "x")}, ""},
		{"altered", []extension.Packet{packet(72, "abc")}, []extension.Packet{packet(72, "abd")}, "false stack entry"},
		{"absent on the spending tx", []extension.Packet{packet(72, "abc")}, []extension.Packet{packet(73, "abc")}, "OP_VERIFY failed"},
		{"absent on the creating tx", nil, []extension.Packet{packet(72, "abc")}, "OP_VERIFY failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ptx := vmtest.Tx{
				Inputs: []vmtest.Input{{
					Instance: instance, Function: "relay", Witness: contract.Witness(t, "relay", nil),
					Value: 1000, Packets: tc.spent,
				}},
				Outputs: []vmtest.Output{{Script: instance.PkScript, Value: 1000}},
				Packets: tc.spending,
			}.Build(t)
			vmtest.Require(t, vmtest.ExecuteAll(ptx, emulatorKey.PubKey()), tc.wantErr)
		})
	}
}

func reissue(t *testing.T, minted, held int64, controlVin int, clock ...arkade.ExecuteOption) error {
	contract := vmtest.Compile(t, "testdata/assets.ark")
	values := map[string][]byte{}
	vmtest.PutAssetID(t, values, "token", token)
	vmtest.PutAssetID(t, values, "control", control)
	instance := vmtest.Instantiate(t, contract, []string{"reissue"}, values, serverKey, emulatorKey.PubKey())
	witness := contract.Witness(t, "reissue", map[string][]byte{
		"minted": vmtest.ScriptInt(t, minted), "held": vmtest.ScriptInt(t, held),
	})
	spec := vmtest.Tx{
		Inputs: []vmtest.Input{
			{Instance: instance, Function: "reissue", Witness: witness, Value: 1000},
			{Script: otherScript, Value: 500, Assets: []vmtest.Asset{{token, 5}}, Packets: []extension.Packet{packet(74, "in")}},
		},
		Outputs: []vmtest.Output{
			{Script: instance.PkScript, Value: 1000, Assets: []vmtest.Asset{{control, 1}, {token, 8}}},
			{Script: otherScript, Value: 500},
		},
		Packets: []extension.Packet{packet(72, "a"), packet(73, "b")},
	}
	spec.Inputs[controlVin].Assets = append(spec.Inputs[controlVin].Assets, vmtest.Asset{ID: control, Amount: 1})
	return vmtest.Execute(spec.Build(t), emulatorKey.PubKey(), 0, clock...)
}

func TestAssets(t *testing.T) {
	vmtest.Require(t, reissue(t, 3, 8, 0, vmtest.WithClock(now)), "")
	vmtest.Require(t, reissue(t, 4, 8, 0), "OP_NUMEQUALVERIFY failed")
	vmtest.Require(t, reissue(t, 3, 7, 0), "false stack entry")
	vmtest.Require(t, reissue(t, 3, 8, 1), "OP_VERIFY failed")
}

func TestBurnAndLayout(t *testing.T) {
	contract := vmtest.Compile(t, "testdata/assets.ark")
	values := map[string][]byte{}
	vmtest.PutAssetID(t, values, "token", token)
	vmtest.PutAssetID(t, values, "control", control)
	instance := vmtest.Instantiate(t, contract, []string{"burn"}, values, serverKey, emulatorKey.PubKey())
	build := func(burned int64) *psbt.Packet {
		return vmtest.Tx{
			Inputs: []vmtest.Input{{
				Instance: instance, Function: "burn", Value: 1000, Assets: []vmtest.Asset{{token, 5}},
				Witness: contract.Witness(t, "burn", map[string][]byte{"burned": vmtest.ScriptInt(t, burned)}),
			}},
			Outputs: []vmtest.Output{{Script: otherScript, Value: 1000, Assets: []vmtest.Asset{{token, 2}}}},
		}.Build(t)
	}
	vmtest.Require(t, vmtest.ExecuteAll(build(3), emulatorKey.PubKey()), "")
	vmtest.Require(t, vmtest.ExecuteAll(build(2), emulatorKey.PubKey()), "false stack entry")

	ptx := vmtest.Tx{
		Inputs:  []vmtest.Input{{Script: otherScript, Value: 1000, Assets: []vmtest.Asset{{token, 5}}}},
		Outputs: []vmtest.Output{{Script: otherScript, Value: 1000, Assets: []vmtest.Asset{{token, 2}}}},
	}.Build(t)
	groups := asset.Packet{{
		AssetId: &token,
		Inputs:  []asset.AssetInput{{Type: asset.AssetInputTypeLocal, Vin: 0, Amount: 5}},
		Outputs: []asset.AssetOutput{{Type: asset.AssetOutputTypeLocal, Vout: 0, Amount: 2}},
	}}
	want, err := extension.NewExtensionFromPackets(groups)
	if err != nil {
		t.Fatal(err)
	}
	wantOut, err := want.TxOut()
	if err != nil {
		t.Fatal(err)
	}
	outs := ptx.UnsignedTx.TxOut
	if len(outs) != 3 || !bytes.Equal(outs[1].PkScript, wantOut.PkScript) || !bytes.Equal(outs[2].PkScript, []byte{0x51, 0x02, 0x4e, 0x73}) {
		t.Fatalf("want output, extension, anchor; got %d outputs", len(outs))
	}
}

func TestClock(t *testing.T) {
	contract := vmtest.Compile(t, "testdata/clock.ark")
	instance := vmtest.Instantiate(t, contract, []string{"reached", "pending"}, nil, serverKey, emulatorKey.PubKey())
	for _, tc := range []struct {
		function string
		at       int64
		wantErr  string
	}{
		{"reached", now, ""},
		{"reached", now + 1, "false stack entry"},
		{"pending", now + 1, ""},
		{"pending", now, "false stack entry"},
	} {
		t.Run(fmt.Sprintf("%s at clock%+d", tc.function, tc.at-now), func(t *testing.T) {
			ptx := vmtest.Tx{
				Inputs: []vmtest.Input{{
					Instance: instance, Function: tc.function, Value: 1000,
					Witness: contract.Witness(t, tc.function, map[string][]byte{"t": vmtest.ScriptInt(t, tc.at)}),
				}},
				Outputs: []vmtest.Output{{Script: instance.PkScript, Value: 1000}},
			}.Build(t)
			vmtest.Require(t, vmtest.Execute(ptx, emulatorKey.PubKey(), 0, vmtest.WithClock(now)), tc.wantErr)
			if tc.function == "reached" && tc.wantErr == "" {
				vmtest.Require(t, vmtest.Execute(ptx, emulatorKey.PubKey(), 0), "false stack entry")
			}
		})
	}
}

func TestProof(t *testing.T) {
	contract := vmtest.Compile(t, "testdata/proof.ark")
	instance := vmtest.Instantiate(t, contract, []string{"renew", "pending"}, nil, serverKey, emulatorKey.PubKey())
	const register = `{"type":"register","onchain_output_indexes":[]}`
	build := func(function string, proof bool, kept int64) *psbt.Packet {
		return vmtest.Tx{
			Proof:   proof,
			Inputs:  []vmtest.Input{{Instance: instance, Function: function, Witness: contract.Witness(t, function, nil), Value: 1000}},
			Outputs: []vmtest.Output{{Script: instance.PkScript, Value: kept}},
		}.Build(t)
	}
	for _, tc := range []struct {
		name     string
		function string
		proof    bool
		vin      int
		kept     int64
		expiry   int64
		message  string
		wantErr  string
	}{
		{"renews in the window", "renew", true, 1, 1000, now + 86400, register, ""},
		{"before the window", "renew", true, 1, 1000, now + 86401, register, "OP_VERIFY failed"},
		{"value not kept", "renew", true, 1, 999, now + 86400, register, "does not preserve source value"},
		{"proof layout, no message", "renew", true, 1, 1000, now + 86400, "", "OP_VERIFY failed"},
		{"outside a proof", "renew", false, 0, 1000, now + 86400, "", "OP_VERIFY failed"},
		{"pending query", "pending", true, 1, 1000, now, `{"type":"get-pending-tx"}`, ""},
		{"registration", "pending", true, 1, 1000, now, register, "false stack entry"},
		{"no message", "pending", true, 1, 1000, now, "", "OP_VERIFY failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			options := []arkade.ExecuteOption{vmtest.WithClock(now), arkade.WithExpiry(tc.expiry)}
			if tc.message != "" {
				options = append(options, arkade.WithIntentMessage(tc.message))
			}
			err := vmtest.Execute(build(tc.function, tc.proof, tc.kept), emulatorKey.PubKey(), tc.vin, options...)
			vmtest.Require(t, err, tc.wantErr)
		})
	}
}

func TestRequireAt(t *testing.T) {
	contract := vmtest.Compile(t, "testdata/tree.ark")
	instance := vmtest.Instantiate(t, contract, []string{"check"}, map[string][]byte{"tagValue": make([]byte, 32)}, serverKey, emulatorKey.PubKey())
	run := func(a, b, c int64) error {
		witness := contract.Witness(t, "check", map[string][]byte{
			"a": vmtest.ScriptInt(t, a), "b": vmtest.ScriptInt(t, b), "c": vmtest.ScriptInt(t, c),
		})
		ptx := vmtest.Tx{
			Inputs:  []vmtest.Input{{Instance: instance, Function: "check", Witness: witness, Value: 1000}},
			Outputs: []vmtest.Output{{Script: otherScript, Value: 1000}},
		}.Build(t)
		return vmtest.Execute(ptx, emulatorKey.PubKey(), 0)
	}
	vmtest.RequireAt(t, run(1, 2, 3), instance, "check", "")
	first := vmtest.RequireAt(t, run(0, 2, 3), instance, "check", "first")
	second := vmtest.RequireAt(t, run(1, 0, 3), instance, "check", "second")
	vmtest.RequireAt(t, run(1, 2, 0), instance, "check", "require(c == 3")
	cause := func(err error) string { return err.Error()[strings.LastIndex(err.Error(), ": "):] }
	if first.Opcode != second.Opcode || cause(first.Err) != cause(second.Err) {
		t.Fatalf("test contract needs two requires with the same VM text: %v / %v", first.Err, second.Err)
	}
	if contract.Statements("check")[first.Index].Message != "first" || first.Line != 6 || second.Line != 7 {
		t.Fatalf("lines %d and %d, want 6 and 7", first.Line, second.Line)
	}
	if _, err := vmtest.Locate(fmt.Errorf("not from the VM"), instance, "check"); err == nil {
		t.Fatal("an error that is not a VM refusal was located")
	}

	tail := vmtest.Instantiate(t, contract, []string{"tail"}, map[string][]byte{"tagValue": make([]byte, 32)}, serverKey, emulatorKey.PubKey())
	runTail := func(p, q string) error {
		ptx := vmtest.Tx{
			Inputs: []vmtest.Input{{Instance: tail, Function: "tail", Value: 1000,
				Witness: contract.Witness(t, "tail", map[string][]byte{"p": []byte(p), "q": []byte(q)})}},
			Outputs: []vmtest.Output{{Script: otherScript, Value: 1000}},
		}.Build(t)
		return vmtest.Execute(ptx, emulatorKey.PubKey(), 0)
	}
	vmtest.RequireAt(t, runTail("a", "a"), tail, "tail", "")
	vmtest.RequireAt(t, runTail("a", "b"), tail, "tail", "same", "OP_NIP")
}

func TestTree(t *testing.T) {
	contract := vmtest.Compile(t, "testdata/tree.ark")
	value := bytes.Repeat([]byte{0x5c}, 32)
	instance := vmtest.Tree(t, contract, map[string][]byte{"tagValue": value}, serverKey, emulatorKey.PubKey())
	tag := instance.Leaves["tag"].Script
	if !bytes.Contains(tag, value) || len(instance.Leaves) != len(contract.Functions) {
		t.Fatalf("tag leaf %x lacks the constructor value", tag)
	}

	var leaf bytes.Buffer
	leaf.WriteByte(byte(txscript.BaseLeafVersion))
	if err := wire.WriteVarBytes(&leaf, 0, tag); err != nil {
		t.Fatal(err)
	}
	node := chainhash.TaggedHash(chainhash.TagTapLeaf, leaf.Bytes())[:]
	path := instance.MerklePath(t, "tag")
	for i := 0; i < len(path); i += 32 {
		pair := [][]byte{node, path[i : i+32]}
		if bytes.Compare(pair[0], pair[1]) > 0 {
			pair[0], pair[1] = pair[1], pair[0]
		}
		node = chainhash.TaggedHash(chainhash.TagTapBranch, pair[0], pair[1])[:]
	}
	internal := schnorr.SerializePubKey(instance.InternalKey)
	tweak := chainhash.TaggedHash(chainhash.TagTapTweak, internal, node)
	var scalar btcec.ModNScalar
	scalar.SetByteSlice(tweak[:])
	lifted, err := schnorr.ParsePubKey(internal)
	if err != nil {
		t.Fatal(err)
	}
	var p, tg, q btcec.JacobianPoint
	lifted.AsJacobian(&p)
	btcec.ScalarBaseMultNonConst(&scalar, &tg)
	btcec.AddNonConst(&p, &tg, &q)
	q.ToAffine()
	output := btcec.NewPublicKey(&q.X, &q.Y).SerializeCompressed()
	if !bytes.Equal(output[1:], instance.PkScript[2:]) || output[0] != instance.Parity() {
		t.Fatalf("recomputed output key %x, tree has %x parity %x", output, instance.PkScript[2:], instance.Parity())
	}
	if err := txscript.VerifyTaprootLeafCommitment(mustControlBlock(t, instance.Leaves["tag"].ControlBlock), instance.PkScript[2:], tag); err != nil {
		t.Fatal(err)
	}
}

func TestGroupedLeaf(t *testing.T) {
	contract := vmtest.Compile(t, "testdata/grouped.ark")
	tree := vmtest.Tree(t, contract, nil, serverKey, emulatorKey.PubKey())
	if len(tree.Leaves) != 2 || tree.Leaves["delayed"] == nil {
		t.Fatalf("Tree instantiated %d leaves, want settle and the delayed leaf grouped under it", len(tree.Leaves))
	}
	alone := vmtest.Instantiate(t, contract, []string{"delayed"}, nil, serverKey, emulatorKey.PubKey())
	emulator := arkade.ComputeArkadeScriptPublicKey(emulatorKey.PubKey(), arkade.ArkadeScriptHash(tree.Scripts["settle"]))
	// The SDK leaves the server key out of a CSV leaf.
	want := vmtest.Assemble(t, []string{"10", "OP_CHECKSEQUENCEVERIFY", "OP_DROP", "<key>", "OP_CHECKSIG"},
		map[string][]byte{"key": schnorr.SerializePubKey(emulator)})
	for _, in := range []*vmtest.Instance{tree, alone} {
		if got := in.Leaves["delayed"].Script; !bytes.Equal(got, want) {
			t.Fatalf("delayed leaf %x, want %x", got, want)
		}
	}
}

func TestRequireAtGroupedLeaf(t *testing.T) {
	contract := vmtest.Compile(t, "testdata/grouped.ark")
	tree := vmtest.Tree(t, contract, nil, serverKey, emulatorKey.PubKey())
	run := func(amount int64) error {
		ptx := vmtest.Tx{
			Inputs: []vmtest.Input{{Instance: tree, Function: "delayed", Value: 1000,
				Witness: contract.Witness(t, "settle", map[string][]byte{"amount": vmtest.ScriptInt(t, amount)})}},
			Outputs: []vmtest.Output{{Script: otherScript, Value: 1000}},
		}.Build(t)
		return vmtest.Execute(ptx, emulatorKey.PubKey(), 0)
	}
	vmtest.RequireAt(t, run(5), tree, "delayed", "")
	if site := vmtest.RequireAt(t, run(4), tree, "delayed", "amount"); site.Line != 6 {
		t.Fatalf("delayed refused at line %d, want settle's require on line 6", site.Line)
	}
	if len(contract.Statements("delayed")) != len(contract.Statements("settle")) {
		t.Fatal("the delayed leaf lists other statements than settle, whose Arkade Script it runs")
	}
}

func TestProofMessageMirrorsPrev(t *testing.T) {
	prev := vmtest.CreatingTx(t, otherScript, 1000, 1)
	ptx := vmtest.Tx{
		Proof:   true,
		Inputs:  []vmtest.Input{{Prev: prev, Vout: 0}},
		Outputs: []vmtest.Output{{Script: otherScript, Value: 1000}},
	}.Build(t)
	if got := ptx.Inputs[0].WitnessUtxo.PkScript; !bytes.Equal(got, otherScript) {
		t.Fatalf("message input script %x, want the spent output's %x", got, otherScript)
	}
}

func mustControlBlock(t *testing.T, raw []byte) *txscript.ControlBlock {
	block, err := txscript.ParseControlBlock(raw)
	if err != nil {
		t.Fatal(err)
	}
	return block
}

func TestSignatures(t *testing.T) {
	contract := vmtest.Compile(t, "testdata/sigs.ark")
	owner, stranger := vmtest.FixedPrivateKey(9), vmtest.FixedPrivateKey(10)
	values := map[string][]byte{"owner": schnorr.SerializePubKey(owner.PubKey())}
	instance := vmtest.Instantiate(t, contract, []string{"signedDigest", "spend"}, values, serverKey, emulatorKey.PubKey())
	build := func(function string, witness map[string][]byte, kept int64) *psbt.Packet {
		return vmtest.Tx{
			Inputs:  []vmtest.Input{{Instance: instance, Function: function, Witness: contract.Witness(t, function, witness), Value: 1000}},
			Outputs: []vmtest.Output{{Script: instance.PkScript, Value: kept}},
		}.Build(t)
	}

	digest := sha256.Sum256([]byte("message"))
	other := sha256.Sum256([]byte("other"))
	for _, tc := range []struct {
		name    string
		sig     []byte
		wantErr string
	}{
		{"digest signed by the owner", vmtest.SignBIP340(t, owner, digest[:]), ""},
		{"another digest", vmtest.SignBIP340(t, owner, other[:]), "OP_CHECKSIGFROMSTACK"},
		{"another key", vmtest.SignBIP340(t, stranger, digest[:]), "OP_CHECKSIGFROMSTACK"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ptx := build("signedDigest", map[string][]byte{"sig": tc.sig, "message": digest[:]}, 1000)
			vmtest.Require(t, vmtest.ExecuteAll(ptx, emulatorKey.PubKey()), tc.wantErr)
		})
	}

	unsigned := map[string][]byte{"sig": {}}
	for _, tc := range []struct {
		name    string
		sig     []byte
		wantErr string
	}{
		{"sighash signed by the owner", vmtest.SignArkadeSighash(t, build("spend", unsigned, 1000), 0, owner), ""},
		{"another key", vmtest.SignArkadeSighash(t, build("spend", unsigned, 1000), 0, stranger), "OP_CHECKSIG"},
		{"another transaction", vmtest.SignArkadeSighash(t, build("spend", unsigned, 999), 0, owner), "OP_CHECKSIG"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ptx := build("spend", map[string][]byte{"sig": tc.sig}, 1000)
			vmtest.Require(t, vmtest.ExecuteAll(ptx, emulatorKey.PubKey()), tc.wantErr)
		})
	}
}
