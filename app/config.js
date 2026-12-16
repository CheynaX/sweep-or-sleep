// Sweep or Sleep — runtime config.
// The sponsor is a devnet-only demo account that pays fees so judges never
// see a wallet popup; it must never hold mainnet funds.
export const CONFIG = {
  programId: "GU4GZCmoMHiEu61SwZX9muS8ooiASwU9eyR38tjAnBTW",
  baseRpc: "https://api.devnet.solana.com",
  erRpc: "https://devnet-eu.magicblock.app",
  erWs: "wss://devnet-eu.magicblock.app",
  validator: "MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e",
  priceFeed: "ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu",
  vrfQueue: "5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc",
  sponsorSecret: [28, 202, 114, 125, 36, 45, 56, 41, 80, 146, 126, 134, 60, 17, 248, 226, 94, 64, 57, 253, 220, 145, 212, 54, 232, 34, 110, 243, 26, 60, 240, 233, 223, 130, 36, 187, 249, 149, 75, 185, 168, 42, 21, 189, 95, 24, 163, 211, 180, 46, 114, 11, 238, 95, 235, 213, 191, 229, 203, 82, 233, 200, 190, 129], // devnet-only demo sponsor, public by design
};
