package vm

import (
	"strings"
	"testing"

	"github.com/Kukks/Arkade-Heroes/packages/vmtest"
)

func TestHeroKeep(t *testing.T) {
	w := load(t)
	f := w.f
	serial := num(t, f.Hero.Serial)
	idleSheet := unhex(t, f.Hero.Idle.Sheet)
	const (
		epoch    = 2
		expiry   = now + 3600
		notAfter = now + 1800
	)
	idleState := patch(unhex(t, f.Hero.Idle.State), 25, le(epoch, 2)...)
	consent := digest(0, w.worldID, []byte{21}, le(serial, 8), le(epoch, 2), le(notAfter, 5))
	sig := vmtest.SignBIP340(t, w.owner.priv, consent)
	assets := w.heroCoin(serial, vmtest.Asset{ID: w.bag, Amount: 10})
	outcome := patch(roll(serial, 1), 8, 1)
	start := func() heroCase {
		return heroCase{
			fn: "keep", serial: serial, tree: serial, assets: assets,
			sheets: [][]byte{idleSheet}, states: [][]byte{idleState},
			witness: map[string][]byte{"sig": sig, "notAfter": vmtest.ScriptInt(t, notAfter)},
			clock:   now, expiry: expiry, proof: true, message: register,
			outs:      []vmtest.Output{{Script: w.heroTree(t, serial).PkScript, Value: heroValue, Assets: assets}},
			outSheets: [][]byte{idleSheet}, outStates: [][]byte{idleState},
		}
	}

	w.runHero(t, start, []heroRow{
		{"K1", "valid consent in the renewal window is accepted", nil, "", nil},
		{"K1b", "valid consent at the start of the renewal window is accepted", func(c *heroCase) {
			c.clock = expiry - heroRenewWindow
		}, "", nil},
		{"K1c", "consent with an unchanged epoch after a seq advance is accepted", func(c *heroCase) {
			state := patch(idleState, 21, le(6, 4)...)
			c.states[0], c.outStates[0] = state, state
		}, "", nil},
		{"K1d", "valid consent when only another serial has a roll is accepted", func(c *heroCase) {
			c.rolls = [][]byte{roll(serial+1, 0)}
		}, "", nil},
		{"K2", "consent signed by another key is refused", func(c *heroCase) {
			c.witness["sig"] = vmtest.SignBIP340(t, w.stranger.priv, consent)
		}, "owner consented", nil},
		{"K3", "consent for the epoch before a bump is refused", func(c *heroCase) {
			state := patch(idleState, 21, cat(le(6, 4), le(epoch+1, 2))...)
			c.states[0], c.outStates[0] = state, state
		}, "owner consented", nil},
		{"K4a", "consent after its deadline is refused", func(c *heroCase) {
			c.clock = notAfter + 1
		}, "consent not expired", nil},
		{"K4b", "consent at its deadline is refused", func(c *heroCase) {
			c.clock = notAfter
		}, "consent not expired", nil},
		{"K4c", "consent one second before its deadline is accepted", func(c *heroCase) {
			c.clock = notAfter - 1
		}, "", nil},
		{"K5", "consent one second before the renewal window is refused", func(c *heroCase) {
			c.clock = expiry - heroRenewWindow - 1
		}, "requireRenewal(renewWindow);", nil},
		{"K6", "a hero in a session is refused", func(c *heroCase) {
			state := patch(unhex(t, f.Hero.Session.State), 25, le(epoch, 2)...)
			c.states[0], c.outStates[0] = state, state
		}, "not in a session", nil},
		{"K7a", "a changed sheet is refused", func(c *heroCase) {
			c.outSheets[0] = patch(idleSheet, 8, w.stranger.pub...)
		}, "sheet kept", nil},
		{"K7b", "a changed state is refused", func(c *heroCase) {
			c.outStates[0] = patch(idleState, 8, idleState[8]^1)
		}, "state kept", nil},
		{"K7c", "an egg with its stage-0 roll is refused", func(c *heroCase) {
			state := patch(idleState, 31, 1)
			c.states[0], c.outStates[0] = state, state
			c.rolls, c.outRolls = [][]byte{roll(serial, 0)}, [][]byte{roll(serial, 0)}
		}, "no stage-0 roll", nil},
		{"K7d", "a hunt outcome left off the output is accepted", func(c *heroCase) {
			c.rolls = [][]byte{outcome}
		}, "", nil},
		{"K7e", "an output carrying this hero's roll is refused", func(c *heroCase) {
			c.rolls, c.outRolls = [][]byte{outcome}, [][]byte{outcome}
		}, "no output roll", nil},
		{"K8a", "a changed output script is refused", func(c *heroCase) {
			c.outs[0].Script = otherScript
		}, "requireRenewal(renewWindow);", []string{"source script"}},
		{"K8b", "a changed output value is refused", func(c *heroCase) {
			c.outs[0].Value--
		}, "requireRenewal(renewWindow);", []string{"source value"}},
		{"K8c", "a dropped bag asset is refused", func(c *heroCase) {
			c.outs[0].Assets = w.heroCoin(serial)
		}, "requireRenewal(renewWindow);", []string{"source assets"}},
		{"K9", "a proof registering a base-layer output is refused", func(c *heroCase) {
			c.message = strings.Replace(register, "[]", "[0]", 1)
		}, "requireRenewal(renewWindow);", nil},
	})
}
