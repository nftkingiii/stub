# Stub

A private cap table on BNB Chain. A company issues shares as encrypted balances. Each
holder sees only their own, and every permission the company gives is on record. A holder can
sell some of their shares on a marketplace with sealed prices, or to one buyer. The whole company
can be sold the same way: each holder seals the lowest price they would take, buyers seal
offers, the contract answers yes or no, and every losing price stays sealed.

**Why it has to be private:** if the lowest prices were public, a buyer would offer exactly
the smallest price that passes, and anyone holding out could be pressured.

Built with the Zama Protocol for the BNB Privacy Hackathon.

**Try it:** [stubshares.vercel.app](https://stubshares.vercel.app). It runs on BSC testnet, so you need a browser wallet with a little test BNB.

**Status:** live on BSC testnet. Not audited, and no real money.

- Registry: [`0x45c788974607531220B457880cE196916014DAB0`](https://testnet.bscscan.com/address/0x45c788974607531220B457880cE196916014DAB0)
- Investor list: [`0x950b61DA87E99c2a6E4481ACcE647D61Af62cE76`](https://testnet.bscscan.com/address/0x950b61DA87E99c2a6E4481ACcE647D61Af62cE76)
- Private share sales: [`0x85Fe0F06CD809256508a96380203F8f551862857`](https://testnet.bscscan.com/address/0x85Fe0F06CD809256508a96380203F8f551862857). Deployed on 26 Dec 2026. The full swap is tested on a local chain. The first testnet sale went through on 1 Jan 2027, between two wallets run by hand, in test money.
- Marketplace: [`0x1d18eDd4D760bF4aFA5DD8aB2fD0F5c178EFF91c`](https://testnet.bscscan.com/address/0x1d18eDd4D760bF4aFA5DD8aB2fD0F5c178EFF91c). Deployed on 1 Jan 2027. The same day a full sale ran through the public site with our own test wallets: a low offer, a good one, [the swap](https://testnet.bscscan.com/tx/0xea62a2ec8a9f11ff14a17f6f54a2465bce53f7a430fb5225205fa373fa91c31a) and the refund.
- Example company, sold on testnet in a five-buyer auction with real encryption and real zero-knowledge proofs: [`0x79d00a26C4cb5EeFbC719141247acBE48fAfe133`](https://testnet.bscscan.com/address/0x79d00a26C4cb5EeFbC719141247acBE48fAfe133). A script, `web/story.mjs`, played every person. The highest bid had no money behind it and lost. The log is in `docs/testnet-run.log`.

## How it works

- `StubCompany` is an ERC-7984 token with whole shares. The owner issues numbered
  certificates. Going past the authorised count issues an encrypted zero.
- `openView` lets a named wallet read chosen balances and records who, what, when and why.
- `proveAtLeast` lets a holder prove they own at least some number of shares. The viewer reads
  the number asked about and a yes or no, never the balance.
- `StubTrade` lets one holder sell some shares to one buyer while the company stays with its
  owner. The seller seals the share count and their least price. The buyer can open the count,
  not the least price, and gets one try at naming a price. If it is enough and both sides can
  deliver, shares and money swap in that transaction. If not, nothing moves. The transaction
  looks the same from outside either way. The owner must have admitted the buyer first.
- `StubMarket` is a marketplace across every company. The seller lists a public number of shares
  and seals the least they would take. Anyone can send one sealed offer, with the money held by
  the contract. The seller can read an offer only if it reaches their least price and is paid for.
  They accept one, and shares and money swap in that transaction. The buyer is never told whether
  their price was high enough, so repeat offers do not help them find the least price. Anyone not
  chosen takes their money back. The owner must admit the buyer before the swap.
- Selling the whole company takes up to five invited buyers. Before bidding closes, each holder can call `sealMinimum` with
  the lowest price they would take. Only that holder can read it, not even the owner.
- Each buyer bids once. The price per share and the escrowed total stay encrypted. When every
  bid is in, or the owner closes bidding, the contract picks the highest funded bid without
  opening any. Whether that bid is funded is public.
- `countHolders` compares the offer with every sealed minimum, 20 holders per call, and adds
  up the shares that say yes, all encrypted. One answer becomes public: which bid won,
  or no. A win needs a funded bid that holders of more than half of all shares would take. Exactly half is a no, and
  so is a holder with no minimum. The owner can accept only with Zama's signed yes.
- Accepting returns every other bid in full.
- The owner can ask for checked investors only. `StubEligibility` keeps a list of anonymous
  codes that a checker adds. A buyer proves in the browser, with a [Semaphore](https://semaphore.pse.dev)
  zero-knowledge proof, that one of those codes is theirs, without saying which. The proof is
  tied to their wallet and to one company.
- `payHolder` pays shares times price to a holder and moves the shares to the buyer.
  Anyone can call it. The last payment passes the company to the buyer.
- `StubRegistry` creates companies.

## What is private

| Fact | Who can read it |
|---|---|
| Shares held | The holder, the company owner, anyone given a view |
| Total issued | The owner, the invited buyer, anyone given a view |
| The best bid | Its buyer, the owner once bidding closes, and each holder once paid |
| Every other bid | The buyer who made it |
| In a sale of some shares: the count, the result and what was paid | The seller and the buyer. The company owner can see the shares move, never the price |
| The seller's least price | The seller only |
| A price that was too low | The buyer who named it |
| That a holder offered shares to a wallet, and that it was answered | Public |
| A share proof's number and answer | The holder and the viewer they chose |
| Which checked investor a buyer is | Nobody, as far as the list is long enough to hide them |
| A holder's lowest price | That holder only |
| How many shares said yes | Nobody |
| Whether the best bid is funded, whether the holders agreed, and which buyer won | Public |
| Who was invited, who has bid, who proved they are checked | Public |
| Which holders set a lowest price | Public |
| Wallet addresses, dates, holder count, authorised shares, reasons for views | Public |

## Limits

- Wallet addresses are public. Use a wallet that is not tied to a name.
- A view cannot be taken back for the balance it was opened on. It stops at the next change.
- Someone given a view can share what they saw, or re-grant it on Zama's access contract.
  Stub's list does not show that second grant.
- The first owner keeps access to the balances they could already read.
- One share class. A yes from more than half the shares binds everyone, once the owner accepts.
- If one holder has more than half the shares, the yes or no is that holder's answer.
- The investor check hides a buyer among everyone on the list, so a short list hides little.
  Stub trusts the checker to check people. The local demo list has four made-up investors and
  no real identity checks, and neither does the testnet list, which holds five test wallets' codes. An investor cannot be taken off the list yet.
- Share proofs are about one moment. Many proofs to the same viewer narrow the number down.
- Each offer teaches the buyer one yes or no. Minimums are cleared after every sale round and
  an unfunded offer always gets a no, so prices cannot be tested quietly.
- The owner can issue shares before the first bid arrives, which changes what
  counts as half. New certificates are public, their size is not.
- After an answered private sale the buyer joins the public holder list, even if the answer was
  no and they hold zero.
- In a private sale the buyer pays the price they named, which can be more than the least price.
- On the marketplace, the share count, the seller and everyone who made an offer are public. So is
  which offer was accepted, which suggests it reached the least price.
- A listing is a claim. The seller's balance is sealed, so the contract cannot refuse a listing
  for shares they do not hold. Accepting then moves nothing and returns the money.
- Shares that have not been issued belong to nobody. An owner without shares of their own is
  paid nothing when the company is sold, and the app warns about it.
- It records shares. It is not a legal share register.

## Run it locally

Needs Node 22.23.4 or later. Local mode does not encrypt anything: it uses Zama's
cleartext stack, for development only.

```powershell
npm install
npx hardhat build
npx hardhat node --network hardhatMainnet
```

In a second terminal:

```powershell
node scripts/local.mjs
npm --prefix web install
npm --prefix web run dev
```

Open http://localhost:5273 and switch between the demo wallets.

## Use BSC testnet

`web/.env.bsc` holds the public addresses. You need a browser wallet with test BNB.

```powershell
npm --prefix web run dev -- --mode bsc
```

To deploy your own copy, delete `docs/testnet.json` and run
`node --env-file=.env.testnet scripts/testnet.mjs`. It also needs `BSC_TESTNET_LAWYER_KEY`, the
wallet that will check investors.

To run the whole story from a script, put a funded test-only key in `.env.testnet`
(`node scripts/wallet.mjs` makes one), then:

```powershell
Set-Location web; node --env-file=../.env.testnet story.mjs
```

## Test

```powershell
npx hardhat test
```
