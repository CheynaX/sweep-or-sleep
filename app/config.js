// Sweep or Sleep — runtime config.
// The sponsor is a devnet-only demo account that pays fees so judges never
// see a wallet popup; it must never hold mainnet funds.
export const CONFIG = {
  programId: "4b3kRuNKWXYTerutEifwEJMpmXxta8PrXjbZzcuFGE9K",
  baseRpc: "https://api.devnet.solana.com",
  erRpc: "https://devnet-as.magicblock.app",
  erWs: "wss://devnet-as.magicblock.app",
  validator: "MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57",
  priceFeed: "ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu",
  vrfQueue: "5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc",
  sponsorSecret: [123, 87, 164, 110, 126, 14, 155, 206, 4, 226, 0, 75, 252, 150, 248, 133, 128, 5, 145, 164, 226, 43, 204, 116, 76, 120, 184, 242, 28, 121, 87, 133, 229, 44, 214, 85, 119, 155, 221, 0, 111, 163, 91, 254, 91, 136, 206, 173, 90, 127, 182, 56, 202, 185, 85, 179, 174, 120, 90, 255, 122, 199, 189, 96], // devnet-only demo sponsor, public by design
};
