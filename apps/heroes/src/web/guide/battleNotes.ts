export const battleNotes = {
  hunt: [
    [
      "Your hero is free to explore. You approve the trail, the time limit and the cost of 10 energy.",
      "Your hero gains 100 XP on entry. Its coin keeps the same sats and gear while the hunt is underway.",
    ],
    [
      "The public draw comes with a signature. Anyone can check that it came from the round picked for this hunt.",
      "This hunt has its own ID, so two heroes using the same public draw get separate rolls.",
      "Mixing the signature with the hunt ID gives a starting number. Anyone can replay the same encounter from it.",
    ],
    [
      "The Wilds keeps a supply of trophies and sats here to pay for successful hunts.",
      "The fight uses your hero’s traits and current level, plus the trail and depth you chose.",
      "The remaining trophies and sats stay in the Wilds for future hunters.",
      "Win or lose, your hero is free again. The hunt record shows the result and the reward.",
      "A win sends your wallet three trophies plus one per depth level, carried on a coin worth 330 sats.",
    ],
    [
      "The hunt is still open, but its deadline has arrived or the hero’s coin needs renewal.",
      "Your hero returns without loot. You keep the XP, and the energy spent on entry stays spent.",
    ],
  ],
  duel: [
    [
      "The challenger chooses a hero, the allowed rival ratings, gear, a time limit and any stake.",
      "The other player picks a hero and decides which item, if any, to bring.",
      "The challenger’s signature approves these terms until expiry. Posting the order alone leaves both hero coins untouched.",
      "The rival signs for this specific order and the challenger’s current records. The acceptance has its own deadline.",
    ],
    [
      "The script on the challenger’s coin checks both signatures and verifies that the two heroes can enter together.",
      "The rival’s coin joins only if the challenger runs the agreed entry checks.",
      "The challenger’s record now names the rival and the duel. Its purse still holds any sats at stake.",
      "The rival’s record shares the same duel ID. The agreed stake sets how much its purse can lose.",
    ],
    [
      "This reusable arena coin runs the rules that check the public draw and prepare both fighters.",
      "The challenger brings its traits and level. The selected item helps only if it’s still in the bag.",
      "The rival’s rating includes any chosen gear still held. Falling outside the agreed range means a forfeit.",
      "The arena recreates its coin at the same value so the fight can advance.",
      "The challenger’s record now holds starting health, equipped stats and the seed that sets the fight rolls.",
      "The rival gets its own starting health and stats. Both fighters share the same seed.",
    ],
    [
      "The arena coin runs up to four more rounds using the fight records both heroes bring.",
      "The challenger resumes with its recorded health and effects. An exact tie at the bell goes to this hero.",
      "The rival resumes from the same round. At the bell, the share of starting health left matters.",
      "The pool keeps its value through every round. The loser’s purse funds any prize.",
      "An unfinished fight saves both heroes’ progress. Once the duel ends, both survive and can play again.",
      "If you agreed to a stake, the loser’s purse pays that amount to the winner’s owner.",
    ],
    [
      "A concession uses both heroes and the arena coin. After expiry, each hero can leave separately.",
      "Both heroes survive. A concession ends the duel for both, while a timeout releases one hero at a time.",
      "Conceding pays the agreed stake to your rival’s owner. Leaving after expiry keeps each purse intact.",
    ],
  ],
  death: [
    [
      "The challenger signs terms allowing permanent loss of this hero, even when the stake is zero.",
      "The rival signs for this specific challenge. Both approvals are needed to put the heroes at risk.",
      "The challenger’s record names the death match rules and the rival. There’s no option to concede.",
      "The rival shares the same match ID. Closing the game cannot cancel the signed match.",
    ],
    [
      "This reusable arena coin checks the public draw and the special rules for a death match.",
      "The challenger can carry up to six kinds of bag assets. Only the chosen item can boost its stats.",
      "The rival must meet the same bag limit. A rating outside the agreed range triggers a forfeit before combat.",
      "The arena keeps this coin ready to check the next stage. Its value stays the same.",
      "After the checks pass, both records hold starting stats and the same seed for the fight rolls.",
    ],
    [
      "The arena uses this coin to check another block of rounds against the recorded rolls.",
      "Both heroes bring their saved fight records. Anyone can advance the match from this point.",
      "The arena recreates the coin so another round block or the final burial can follow.",
      "Both hero coins still exist after a knockout. Burial is the step that makes defeat permanent.",
    ],
    [
      "The arena checks that the records prove a winner and that the match is still live.",
      "The winner brings its traits and the fight seed, which determines which hidden traits can change.",
      "Burial destroys the losing hero’s HERO units. Its owner can never play that hero again.",
      "The arena coin keeps its value and can serve another match.",
      "The winner returns to play. A higher-tier visible trait from the loser can replace a hidden trait.",
      "The losing owner gets the contents of the bag and the sats left after any stake is paid.",
      "Any agreed stake goes to the winner’s owner. A zero stake still puts both heroes at risk.",
    ],
  ],
} as const;
