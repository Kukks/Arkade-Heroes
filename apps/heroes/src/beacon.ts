import { QUICKNET, fetchLatest as fetchDrandLatest, fetchRound as fetchDrandRound } from "@arkade/beacon";

export {
  QUICKNET as BEACON, DRAND_RELAYS as BEACON_RELAYS,
  roundAt, timeOfRound, verifyQuicknet as verifyBeacon, type ChainInfo,
} from "@arkade/beacon";

export const fetchRound = (round: number) => fetchDrandRound(round, { chain: QUICKNET });
export const fetchLatest = () => fetchDrandLatest({ chain: QUICKNET });
