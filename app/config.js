// Sweep or Sleep — runtime config.
// The sponsor is a devnet-only demo account that pays fees so judges never
// see a wallet popup; it must never hold mainnet funds.
export const CONFIG = {
  programId: "HmkEECS1bPo4zmSZKK1jFLq27KntCwRk54Hd9EKCFs9e",
  baseRpc: "https://api.devnet.solana.com",
  erRpc: "https://devnet-as.magicblock.app",
  erWs: "wss://devnet-as.magicblock.app",
  validator: "MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57",
  priceFeed: "ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu",
  vrfQueue: "5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc",
  sponsorSecret: [197, 113, 210, 171, 143, 145, 83, 24, 113, 55, 178, 229, 125, 55, 196, 26, 47, 97, 148, 218, 143, 220, 206, 154, 252, 147, 198, 229, 98, 145, 42, 3, 140, 245, 96, 118, 86, 205, 129, 73, 24, 80, 95, 204, 232, 69, 33, 143, 233, 32, 17, 170, 138, 221, 250, 174, 65, 238, 200, 130, 45, 105, 162, 123], // devnet-only demo sponsor, public by design
};
