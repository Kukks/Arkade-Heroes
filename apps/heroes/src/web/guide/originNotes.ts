export const originNotes = {
  start: [
    [
      "The daily course changes at midnight UTC, so friends in different time zones can play the same gates.",
      "Each of the five gates has its own opponent and battle rolls for the day.",
      "Your browser picks a foe you can beat with at least two different relics across the three champions.",
      "Retry the same pairing and the fight plays out exactly the same way. Try swapping a relic.",
    ],
    [
      "The champion sets your starting stats. A relic boosts one stat at the expense of another.",
      "Your foe keeps the same stats on every retry, so you can test what counters its strengths.",
      "This starting value gives everyone the same sequence of battle rolls for this gate.",
      "The game records each move so you can replay a hit and see how much health it cost.",
      "Your health bonus depends on the share of your starting health left when you win.",
      "A victory earns 100 points plus your remaining health percentage and ten points per unused round.",
    ],
    [
      "The day in a challenge link lets your friend rebuild the course you played.",
      "The link lists your champion and relic for each win. A winning relic must sit out the next gate.",
      "Your friend’s browser replays the choices and adds up the points. It checks the run without identifying the player.",
      "Compare your running total with your friend’s at the same gate to see who leads.",
    ],
    [
      "Each hero has an Arkade coin. The number of HERO units on that coin equals the hero’s serial number.",
      "Packets are records attached to the transaction. The hero’s serial ties its sheet, state and optional roll together.",
      "The sheet names the key that can approve owner actions, such as giving the hero to a friend.",
      "The sheet stores the hero’s genes. Some shape its appearance, while hidden variants can surface in its children.",
      "The state tracks experience, energy timing and breeding uses. It also shows whether the hero is busy.",
    ],
  ],
  summon: [
    [
      "Sats are small units of bitcoin. Your wallet pays the summon price plus 330 sats for the egg.",
      "This offer holds the payment for your egg. You can cancel while the offer remains unspent.",
    ],
    [
      "The hatchery gives your egg a unique serial number and uses one spot from the limited supply of founders.",
      "Your payment is tied to your wallet. Your signed card tells the hatchery where future payouts should go.",
      "The egg keeps 330 sats. Its records name you as the owner and lock in the future draw for its genes.",
      "The hatchery carries its remaining counters forward, ready to assign a different serial to the next egg.",
      "The world’s treasury receives the summon price. The 330 sats for your egg stay with it.",
    ],
    [
      "The egg already has a serial and a draw number. Anyone can bring the signed result from drand.",
      "The draw and serial determine your founder’s genes. Your hero is ready to play with seven breeding uses.",
    ],
  ],
  training: [
    [
      "This saved time is the starting point for counting energy. Spending energy moves it forward.",
      "The game counts whole six-minute intervals since the saved time, looking back at most ten hours.",
      "You can store up to 100 energy. The hero’s script checks the amount when you act.",
    ],
    [
      "Your fresh hero is free to train. You approve spending ten energy before the deadline.",
      "The same hero reaches level two. Its new record shows 100 XP and accounts for the energy spent.",
    ],
    [
      "Experience sets your level. Even at the level cap, training contributes only 20 of the 100 mastery points.",
      "Each zone rewards your deepest qualifying victory. Explore another zone or push deeper to earn more credit.",
      "Win full fights against different heroes from different wallets. Each rival needs at least 90% of your equipped rating.",
      "The game adds up achievements from the records it can read. Older battles may reveal more points.",
      "A title celebrates your progress. It gives you bragging rights and leaves your battle stats unchanged.",
    ],
  ],
  breed: [
    [
      "The first parent’s owner approves the partner, draw, fees and deadline. This parent’s purse will cover the cost.",
      "If another player owns the second parent, their signed offer sets the stud fee and expiry.",
      "These signatures authorize the pairing. Both parents keep their uses and funds until the egg is made.",
    ],
    [
      "The first parent needs enough in its purse to cover the egg, breeding fee and any stud fee.",
      "The second parent contributes genes. It must be rested, free and have a breeding use left.",
      "The hatchery supplies a fresh serial for the child, just as it does for a founder.",
      "The dam keeps its gear and remaining balance. It spends one breeding use and begins resting.",
      "The sire keeps its funds and gear. It also spends one breeding use and begins resting.",
      "The dam’s owner gets the egg. Its coin holds 330 sats and its records preserve both parents’ genes.",
      "The hatchery spends one SEQ unit for the serial. Breeding leaves the GEN0 supply for founders untouched.",
      "The world’s treasury receives the breeding price from the dam’s purse.",
      "Any agreed stud fee goes to the sire’s owner. Pairing your own heroes carries no stud fee.",
    ],
    [
      "The roll is a snapshot of both parents’ genes and whether they’re related. The public draw decides the mix.",
      "The child now has its own visible and hidden traits. Vitality and generation determine its starting breeding uses.",
    ],
  ],
  inside: [
    [
      "At world creation, this vault holds the counters that limit how many heroes the hatchery can create.",
      "The publisher moves those counters under the hatchery’s rules. The supply stays unchanged during this handoff.",
    ],
    [
      "The world’s identifier ties your friend’s signed card to the game world where the gift happens.",
      "These payment instructions tell the game where to send your friend’s future payouts.",
      "Your friend signs the card to confirm their payout details. Giving the hero still requires your approval.",
    ],
    [
      "You choose a hero outside a session and approve the recipient. The hero’s entire purse and bag go along.",
      "The same serial now belongs to your friend. The hero keeps its genes, progress, gear and balance.",
    ],
    [
      "This is the gift itself. The transaction names the coin being spent and the replacement carrying your friend’s hero.",
      "These supporting transactions travel with the gift. The operator signs them and returns them to the game.",
      "The game checks that the operator’s receipt identifies the exact transaction it submitted.",
      "The game returns the signed checkpoints to finish the same gift. Your friend can now play the hero.",
    ],
  ],
} as const;
