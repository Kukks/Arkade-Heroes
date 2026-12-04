package vmtest

import (
	"bytes"
	"fmt"
	"math/big"
	"reflect"
	"slices"
	"strings"
	"testing"
	"unsafe"

	"github.com/arkade-os/arkd/pkg/ark-lib/asset"
	"github.com/arkade-os/arkd/pkg/ark-lib/txutils"
	"github.com/arkade-os/emulator/pkg/arkade"
	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/btcec/v2/schnorr"
	"github.com/btcsuite/btcd/psbt/v2"
	"github.com/btcsuite/btcd/txscript/v2"
	"github.com/btcsuite/btcd/wire/v2"
)

type prevOutFetcher struct {
	txscript.PrevOutputFetcher
	arkTxs map[wire.OutPoint]*wire.MsgTx
}

func (f *prevOutFetcher) FetchPrevOutArkTx(outpoint wire.OutPoint) *wire.MsgTx {
	return f.arkTxs[outpoint]
}

func (f *prevOutFetcher) FetchVtxoPrevOutPkScript(outpoint wire.OutPoint) []byte {
	tx := f.arkTxs[outpoint]
	if tx == nil || int(outpoint.Index) >= len(tx.TxOut) {
		return nil
	}
	return tx.TxOut[outpoint.Index].PkScript
}

// PrevOutFetcher serves each input's witness UTXO and creating transaction from the PSBT.
func PrevOutFetcher(ptx *psbt.Packet) (arkade.ArkPrevOutFetcher, error) {
	prevouts := make(map[wire.OutPoint]*wire.TxOut, len(ptx.Inputs))
	arkTxs := make(map[wire.OutPoint]*wire.MsgTx, len(ptx.Inputs))
	for index, input := range ptx.Inputs {
		outpoint := ptx.UnsignedTx.TxIn[index].PreviousOutPoint
		prevouts[outpoint] = input.WitnessUtxo

		fields, err := txutils.GetArkPsbtFields(ptx, index, arkade.PrevArkTxField)
		if err != nil {
			return nil, fmt.Errorf("read previous Ark transaction: %w", err)
		}
		if len(fields) != 1 {
			return nil, fmt.Errorf("input %d has %d previous Ark transactions", index, len(fields))
		}
		prevTx := fields[0]
		arkTxs[outpoint] = &prevTx
	}

	return &prevOutFetcher{
		PrevOutputFetcher: txscript.NewMultiPrevOutFetcher(prevouts),
		arkTxs:            arkTxs,
	}, nil
}

// WithClock sets the operator clock checkTime compares against, in Unix seconds.
// The emulator only reads time.Now() into an unexported field, so this writes it directly.
func WithClock(unix int64) arkade.ExecuteOption {
	return func(engine *arkade.Engine) {
		field := reflect.ValueOf(engine).Elem().FieldByName("currentTime")
		value := reflect.ValueOf(arkade.BigNumFromInt64(unix))
		if !field.IsValid() || field.Type() != value.Type() {
			panic("vmtest: arkade.Engine.currentTime changed; update WithClock")
		}
		reflect.NewAt(field.Type(), unsafe.Pointer(field.UnsafeAddr())).Elem().Set(value)
	}
}

func execute(ptx *psbt.Packet, emulatorKey *btcec.PublicKey, vin int, options ...arkade.ExecuteOption) error {
	fetcher, err := PrevOutFetcher(ptx)
	if err != nil {
		return err
	}
	packet, err := arkade.FindEmulatorPacket(ptx.UnsignedTx)
	if err != nil {
		return fmt.Errorf("find emulator packet: %w", err)
	}
	if len(packet) == 0 {
		return fmt.Errorf("emulator packet not found")
	}

	ran := false
	for _, entry := range packet {
		if vin >= 0 && int(entry.Vin) != vin {
			continue
		}
		ran = true
		script, err := arkade.ReadArkadeScript(ptx, emulatorKey, entry)
		if err != nil {
			return fmt.Errorf("read input %d script: %w", entry.Vin, err)
		}
		if err := script.Execute(ptx.UnsignedTx, fetcher, int(entry.Vin), options...); err != nil {
			return fmt.Errorf("execute input %d script: %w", entry.Vin, err)
		}
	}
	if !ran {
		return fmt.Errorf("no emulator entry for input %d", vin)
	}
	return nil
}

// Execute runs the Arkade Script of input vin.
func Execute(ptx *psbt.Packet, emulatorKey *btcec.PublicKey, vin int, options ...arkade.ExecuteOption) error {
	return execute(ptx, emulatorKey, vin, options...)
}

// ExecuteAll runs every entry of the emulator packet, as the operator does for an Ark transaction.
func ExecuteAll(ptx *psbt.Packet, emulatorKey *btcec.PublicKey, options ...arkade.ExecuteOption) error {
	return execute(ptx, emulatorKey, -1, options...)
}

// Require fails tb unless err is nil (wantErr "") or contains wantErr.
func Require(tb testing.TB, err error, wantErr string) {
	tb.Helper()

	switch {
	case wantErr == "" && err != nil:
		tb.Fatalf("VM rejected compiled script: %v", err)
	case wantErr == "":
	case err == nil:
		tb.Fatalf("VM accepted invalid transaction, wanted %q", wantErr)
	case !strings.Contains(err.Error(), wantErr):
		tb.Fatalf("VM error %q does not contain %q", err, wantErr)
	}
}

// SignArkadeSighash signs input inputIndex's Arkade sighash, the digest a covenant-body checkSig verifies.
func SignArkadeSighash(tb testing.TB, ptx *psbt.Packet, inputIndex int, privateKey *btcec.PrivateKey) []byte {
	tb.Helper()

	if inputIndex < 0 || inputIndex >= len(ptx.Inputs) {
		tb.Fatalf("input index %d out of range", inputIndex)
	}
	input := ptx.Inputs[inputIndex]
	if len(input.TaprootLeafScript) != 1 {
		tb.Fatalf("input %d has %d taproot leaves", inputIndex, len(input.TaprootLeafScript))
	}
	fetcher, err := PrevOutFetcher(ptx)
	if err != nil {
		tb.Fatal(err)
	}
	leafScript := input.TaprootLeafScript[0]
	digest, err := arkade.CalcArkadeScriptSignatureHash(
		txscript.NewTxSigHashes(ptx.UnsignedTx, fetcher),
		txscript.SigHashDefault,
		ptx.UnsignedTx,
		inputIndex,
		fetcher,
		txscript.NewTapLeaf(leafScript.LeafVersion, leafScript.Script),
	)
	if err != nil {
		tb.Fatalf("Arkade sighash: %v", err)
	}
	return SignBIP340(tb, privateKey, digest)
}

func SignBIP340(tb testing.TB, privateKey *btcec.PrivateKey, digest []byte) []byte {
	tb.Helper()

	signature, err := schnorr.Sign(privateKey, digest)
	if err != nil {
		tb.Fatalf("sign BIP340 digest: %v", err)
	}
	return signature.Serialize()
}

func ScriptInt(tb testing.TB, value int64) []byte {
	tb.Helper()

	encoded, err := arkade.BigNumFromInt64(value).Bytes()
	if err != nil {
		tb.Fatalf("encode script integer %d: %v", value, err)
	}
	return encoded
}

func ScriptBigInt(tb testing.TB, value *big.Int) []byte {
	tb.Helper()

	encoded := bytes.TrimLeft(new(big.Int).Abs(value).Bytes(), "\x00")
	encoded = slices.Clone(encoded)
	slices.Reverse(encoded)
	if len(encoded) > 0 && encoded[len(encoded)-1]&0x80 != 0 {
		encoded = append(encoded, 0)
	}
	number, err := arkade.BigNumFromBytes(encoded)
	if err != nil {
		tb.Fatalf("encode big integer: %v", err)
	}
	if encoded, err = number.Bytes(); err != nil {
		tb.Fatalf("encode big integer: %v", err)
	}
	if value.Sign() < 0 {
		encoded[len(encoded)-1] |= 0x80
	}
	return encoded
}

// PutAssetID sets the "name.txid" and "name.gidx" values an AssetId parameter flattens to.
func PutAssetID(tb testing.TB, values map[string][]byte, name string, id asset.AssetId) {
	tb.Helper()

	values[name+".txid"] = id.Txid[:]
	values[name+".gidx"] = ScriptInt(tb, int64(id.Index))
}

func FixedPrivateKey(value byte) *btcec.PrivateKey {
	privateKey, _ := btcec.PrivKeyFromBytes(bytes.Repeat([]byte{value}, 32))
	return privateKey
}

func FixedPublicKey(value byte) *btcec.PublicKey {
	return FixedPrivateKey(value).PubKey()
}
