export const tradeNotes = {
  forge: [
    [
      "The forge holds a special coin that lets it create gear when you pay the recipe’s trophy price.",
      "Your wallet supplies the trophies. The forge uses exactly the number listed for Swift Boots.",
      "The forge gets its control token and sats back, ready for the next player’s recipe.",
      "Your wallet receives one pair of Swift Boots, your sats and any trophies or other assets left over.",
    ],
    [
      "Your boots start in your wallet. Move them into your hero’s bag to use them in a duel.",
      "These sats travel with the boots. Once you finish packing, your hero can spend them from its purse.",
      "This temporary coin holds both the boots and the sats. You can reclaim it while it remains unspent.",
    ],
    [
      "Choose one of your idle heroes with room for the boots. A bag can hold six kinds of items.",
      "Your approval names the exact deposit to unpack. Everything in it must go to the chosen hero.",
      "The hero now carries the boots and 330 more sats. Choose the boots at duel entry to use them.",
    ],
    [
      "This shared coin brings the duel rules into play. They check that both heroes entered the same match.",
      "Each hero brings its gear choice and bag. The duel checks that each still carries the chosen item.",
      "The shared coin returns to the pool so the duel rules can run again.",
      "Each record saves the stats used for this fight. Swift Boots add two initiative, even if you carry several pairs.",
    ],
  ],
  market: [
    [
      "This number picks out one specific hero in this world, even if another hero looks identical.",
      "You set the sale price in sats and the last moment a buyer can use your listing.",
      "Signing leaves the hero on your roster. A matching sale can now go through while you’re away.",
    ],
    [
      "The buyer sets aside their maximum price plus 330 sats so the purchase can return change.",
      "The bid can buy only the named hero within the price limit. The buyer can cancel an unspent bid.",
    ],
    [
      "The hero must be idle. Its purse and bag go with it, even if their contents changed after listing.",
      "This coin supplies the payment. The sale checks that the bid names this hero and covers the asking price.",
      "The hero keeps its serial, gear and purse. Its record now names the buyer as owner.",
      "The seller’s payout address receives the exact price they signed for this hero.",
      "The buyer gets back the extra 330 sats plus any difference between their maximum bid and the sale price.",
    ],
  ],
  items: [
    [
      "The player starting the trade chooses what to give and what they’ll accept in return.",
      "The offer holds those goods and sats until a swap fills it or its owner cancels it.",
    ],
    [
      "The second player reviews both sides and sets aside what the first player asked for.",
      "This second offer reverses the trade and names where the second player wants their payment sent.",
    ],
    [
      "The first player’s offer supplies their side of the swap and checks that they receive what they requested.",
      "The second offer checks the other half. Both offers must still be open for the swap to work.",
      "The first player receives the requested sats and any agreed items at the address they chose.",
      "The second player gets their share in the same transaction. The trade can’t pay just one side.",
    ],
  ],
  keep: [
    [
      "A stalled fight can tie up your hero until the session deadline or the start of its renewal window.",
      "Your hero leaves the session with its purse and gear intact. This way out awards no fight prize.",
    ],
    [
      "The coin carrying your hero is nearing expiry. Your wallet signs to refresh it while the game is open.",
      "A new coin carries the same hero, progress, purse and gear forward with a later expiry.",
    ],
    [
      "An idle hero can come due for renewal while you’re away. Its coin still follows the same renewal rules.",
      "Your signature lets a helper renew this hero until a deadline. Selling or transferring the hero ends that permission.",
      "The helper refreshes the coin. You keep ownership, and your hero keeps its progress, purse and gear.",
    ],
  ],
} as const;
