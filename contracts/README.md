# Bonded

**Live on Robinhood Chain:** [`0xc6f32159b4827210dc337377a5855b248169816a`](https://robin.etherscan.io/address/0xc6f32159b4827210dc337377a5855b248169816a), deployed 2026-12-03 in tx [`0x46d8…3731`](https://robin.etherscan.io/tx/0x46d8c1d7a7f001f86b453cd736c6483f0c330ea6a4cd7a8e44fc7e0e620f3731). The bytecode matches this folder's build at commit 47cb521.

A Pons creator locks $PONSPAYS on their own launch. If their bag of that token drops past the
limit before the bond comes back, anyone can slash it: 90% is burned, 10% goes to whoever
slashed it. Keep the bag until the lock ends and the full bond goes back to the creator.

| Level  | Bond            | Lock    | Bag can drop |
|--------|-----------------|---------|--------------|
| Bronze | 1M $PONSPAYS    | 24h     | 20%          |
| Silver | 5M $PONSPAYS    | 7 days  | 10%          |
| Gold   | 20M $PONSPAYS   | 30 days | 5%           |

## Rules the contract enforces

- Only the token's creator can bond it. The contract checks `token.deployer()`, and checks that an
  allowed Pons factory confirms it launched the token (`getLaunchedToken`), so fake tokens fail.
- One active bond per token. The creator must hold some of the token.
- The snapshot is the creator's balance when bonding. Selling and moving both count.
- `slash(id)`: anyone, any time the bag is under the limit and the bond is still active.
- `unlock(id)`: anyone, after the lock ends, if the bag is still at or above the limit.
  The bond always goes to the creator. **Unlock first, then sell.**
- Claiming creator fees never touches the bag, so it never breaks a bond.

## What the owner can and cannot do

Can: add or remove Pons factories, and pause **new** bonds.
Cannot: move, return or slash any bond, change the levels, or block unlock or slash.

## Known limits

- A creator can move tokens to a second wallet before bonding, so the snapshot is smaller.
  The site shows the snapshot as % of supply and flags linked wallets. The contract can't see that.
- A creator who sells and buys back before anyone slashes is not slashed. The keeper checks often.
- A creator can slash their own bond from another wallet and get the 10% back. Dumping still costs 90%.
- Not audited yet.

## Test

```sh
forge install foundry-rs/forge-std --no-git   # first time only
forge test
ROBINHOOD_RPC_URL=https://rpc.mainnet.chain.robinhood.com forge test --match-contract Fork
```

The fork tests run locally against a copy of Robinhood Chain with the real $PONSPAYS, real Pons
factories and a real launch. Nothing is sent to the network.

## Deploy (you sign it)

```sh
export ROBINHOOD_RPC_URL=https://rpc.mainnet.chain.robinhood.com
BONDED_OWNER=0xYourWallet forge script script/Deploy.s.sol \
  --rpc-url robinhood --broadcast --interactives 1
```

`--interactives 1` asks for the deployer private key in the terminal and never writes it to disk.
A hardware wallet works too: replace it with `--ledger`. Put the printed address in `config.json`
as `bonded`.
