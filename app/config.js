// Sweep or Sleep — runtime config.
// programId and sponsorSecret are PLACEHOLDERS until the devnet deploy lands.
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
  sponsorSecret: [], // PLACEHOLDER: 64-byte array, filled after deploy
};
