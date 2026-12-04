package vmtest

import (
	"testing"

	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/arkade-os/arkd/pkg/ark-lib/extension"
	"github.com/arkade-os/arkd/pkg/ark-lib/txutils"
	"github.com/arkade-os/emulator/pkg/arkade"
	"github.com/btcsuite/btcd/psbt/v2"
	"github.com/btcsuite/btcd/wire/v2"
)

type Asset struct {
	ID     asset.AssetId
	Amount uint64
}

// Input spends output Vout of Prev, or of a generated creating transaction paying
// Value to the input's script and carrying Packets in its extension.
type Input struct {
	Instance *Instance
	Function string // empty: no emulator entry for this input
	Witness  wire.TxWitness
	Script   []byte // pkScript when Instance is nil
	Value    int64
	Assets   []Asset
	Packets  []extension.Packet
	Prev     *wire.MsgTx
	Vout     uint32
}

type Output struct {
	Script []byte
	Value  int64
	Assets []Asset
}

// Tx describes a spending transaction. Ark layout (version 3): Outputs, then the
// extension, then the P2A anchor; tx.numOutputs counts both. Proof layout (version 2):
// input 0 is the message input mirroring Inputs[0], so Inputs[i] spends at vin i+1;
// Outputs, then the extension, no anchor.
type Tx struct {
	Version  int32 // 0 picks 3, or 2 for a proof
	LockTime uint32
	Proof    bool
	Inputs   []Input
	Outputs  []Output
	Packets  []extension.Packet
	// Groups (such as a fresh issuance) follow the groups collected from Assets, one per
	// asset id: a reissue is outputs above inputs beside a spent control asset, a burn the reverse.
	Groups asset.Packet
}

func (in Input) pkScript() []byte {
	if in.Prev != nil {
		return in.Prev.TxOut[in.Vout].PkScript
	}
	if in.Instance != nil {
		return in.Instance.PkScript
	}
	return in.Script
}

func extensionOut(tb testing.TB, packets ...extension.Packet) *wire.TxOut {
	tb.Helper()

	ext, err := extension.NewExtensionFromPackets(packets...)
	if err != nil {
		tb.Fatalf("extension: %v", err)
	}
	out, err := ext.TxOut()
	if err != nil {
		tb.Fatalf("extension output: %v", err)
	}
	return out
}

// CreatingTx is an Ark transaction paying value to pkScript at output 0; nonce keeps txids distinct.
func CreatingTx(tb testing.TB, pkScript []byte, value int64, nonce uint32, packets ...extension.Packet) *wire.MsgTx {
	tb.Helper()

	tx := wire.NewMsgTx(3)
	tx.AddTxIn(&wire.TxIn{PreviousOutPoint: wire.OutPoint{Index: nonce}})
	tx.AddTxOut(&wire.TxOut{Value: value, PkScript: pkScript})
	if len(packets) > 0 {
		tx.AddTxOut(extensionOut(tb, packets...))
	}
	tx.AddTxOut(txutils.AnchorOutput())
	return tx
}

func (s Tx) assetPacket(vinOffset int) asset.Packet {
	var order []asset.AssetId
	groups := map[asset.AssetId]*asset.AssetGroup{}
	group := func(id asset.AssetId) *asset.AssetGroup {
		if g, ok := groups[id]; ok {
			return g
		}
		g := &asset.AssetGroup{AssetId: &id}
		groups[id] = g
		order = append(order, id)
		return g
	}
	for i, in := range s.Inputs {
		for _, a := range in.Assets {
			g := group(a.ID)
			g.Inputs = append(g.Inputs, asset.AssetInput{Type: asset.AssetInputTypeLocal, Vin: uint16(i + vinOffset), Amount: a.Amount})
		}
	}
	for o, out := range s.Outputs {
		for _, a := range out.Assets {
			g := group(a.ID)
			g.Outputs = append(g.Outputs, asset.AssetOutput{Type: asset.AssetOutputTypeLocal, Vout: uint16(o), Amount: a.Amount})
		}
	}
	packet := make(asset.Packet, 0, len(order)+len(s.Groups))
	for _, id := range order {
		packet = append(packet, *groups[id])
	}
	return append(packet, s.Groups...)
}

// Build lays out the transaction as a PSBT whose inputs carry their witness UTXO, creating
// transaction and, for Arkade Script inputs, the function's leaf.
func (s Tx) Build(tb testing.TB) *psbt.Packet {
	tb.Helper()

	if len(s.Inputs) == 0 {
		tb.Fatal("transaction has no inputs")
	}
	offset, version := 0, s.Version
	if s.Proof {
		offset = 1
		if version == 0 {
			version = 2
		}
	} else if version == 0 {
		version = 3
	}

	prevs := make([]*wire.MsgTx, len(s.Inputs))
	vouts := make([]uint32, len(s.Inputs))
	tx := wire.NewMsgTx(version)
	tx.LockTime = s.LockTime
	var message *wire.MsgTx
	if s.Proof {
		message = wire.NewMsgTx(0)
		message.AddTxIn(&wire.TxIn{PreviousOutPoint: wire.OutPoint{Index: 0xffffffff}})
		message.AddTxOut(&wire.TxOut{PkScript: s.Inputs[0].pkScript()})
		tx.AddTxIn(&wire.TxIn{PreviousOutPoint: wire.OutPoint{Hash: message.TxHash()}})
	}
	var entries []arkade.EmulatorEntry
	for i, in := range s.Inputs {
		prevs[i], vouts[i] = in.Prev, in.Vout
		if prevs[i] == nil {
			prevs[i] = CreatingTx(tb, in.pkScript(), in.Value, uint32(i), in.Packets...)
			vouts[i] = 0
		}
		tx.AddTxIn(&wire.TxIn{PreviousOutPoint: wire.OutPoint{Hash: prevs[i].TxHash(), Index: vouts[i]}})
		if in.Function != "" {
			script, ok := in.Instance.Scripts[in.Function]
			if !ok {
				tb.Fatalf("input %d: function %q not instantiated", i, in.Function)
			}
			entries = append(entries, arkade.EmulatorEntry{Vin: uint16(i + offset), Script: script, Witness: in.Witness})
		}
	}
	for _, out := range s.Outputs {
		tx.AddTxOut(&wire.TxOut{Value: out.Value, PkScript: out.Script})
	}

	var packets []extension.Packet
	if assets := s.assetPacket(offset); len(assets) > 0 {
		packets = append(packets, assets)
	}
	packets = append(packets, s.Packets...)
	if len(entries) > 0 {
		emulatorPacket, err := arkade.NewPacket(entries...)
		if err != nil {
			tb.Fatalf("emulator packet: %v", err)
		}
		packets = append(packets, emulatorPacket)
	}
	if len(packets) > 0 {
		tx.AddTxOut(extensionOut(tb, packets...))
	}
	if !s.Proof {
		tx.AddTxOut(txutils.AnchorOutput())
	}

	ptx, err := psbt.NewFromUnsignedTx(tx)
	if err != nil {
		tb.Fatalf("PSBT: %v", err)
	}
	if message != nil {
		ptx.Inputs[0].WitnessUtxo = message.TxOut[0]
		if err := txutils.SetArkPsbtField(ptx, 0, arkade.PrevArkTxField, *message); err != nil {
			tb.Fatalf("message input: %v", err)
		}
	}
	for i, in := range s.Inputs {
		vin := i + offset
		ptx.Inputs[vin].WitnessUtxo = prevs[i].TxOut[vouts[i]]
		if err := txutils.SetArkPsbtField(ptx, vin, arkade.PrevArkTxField, *prevs[i]); err != nil {
			tb.Fatalf("previous Ark transaction: %v", err)
		}
		if in.Function != "" {
			ptx.Inputs[vin].TaprootLeafScript = []*psbt.TaprootTapLeafScript{in.Instance.Leaves[in.Function]}
		}
	}
	return ptx
}
