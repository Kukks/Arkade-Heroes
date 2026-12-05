import { setTimeout as delay } from "node:timers/promises";

interface FundingWallet {
  getBoardingAddress(): Promise<string>;
  getSpendableVtxos(): Promise<readonly { value: number; assets?: readonly unknown[] }[]>;
  getBoardingUtxos(): Promise<readonly { txid: string; vout: number; value: number; status: { confirmed: boolean } }[]>;
  settle(): Promise<string>;
}

export async function waitForGenesisFunds(wallet: FundingWallet, requiredSats: bigint, timeoutMs: number, log: (message: string) => void = console.log): Promise<void> {
  const address = await wallet.getBoardingAddress();
  log(`Genesis needs ${requiredSats} spendable sats. The boarding address is ${address}.`);
  const deadline = Date.now() + timeoutMs;
  const boarded = new Set<string>();
  const outpoint = (coin: { txid: string; vout: number }) => `${coin.txid}:${coin.vout}`;

  while (true) {
    const coins = await wallet.getSpendableVtxos();
    if (coins.some((coin) => coin.assets?.length)) throw new Error("Genesis needs a funding wallet without assets.");
    const available = coins.reduce((sum, coin) => sum + BigInt(coin.value), 0n);
    if (available >= requiredSats) return;
    if (Date.now() >= deadline) {
      throw new Error(`Genesis needs ${requiredSats} spendable sats, but the wallet holds ${available}. Fund ${address} and retry.`);
    }

    const deposits = (await wallet.getBoardingUtxos()).filter((coin) => coin.status.confirmed && !boarded.has(outpoint(coin)));
    const confirmed = deposits.reduce((sum, coin) => sum + BigInt(coin.value), 0n);
    if (available + confirmed >= requiredSats) {
      await wallet.settle();
      for (const coin of deposits) boarded.add(outpoint(coin));
      continue;
    }
    await delay(Math.max(0, Math.min(5_000, deadline - Date.now())));
  }
}
