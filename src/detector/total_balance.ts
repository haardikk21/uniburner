import type { TokenRow, V3PoolRow } from "../db/schema";

export class TotalTokenBalance {
  public token: TokenRow;
  public total: bigint;
  public direct: bigint;
  public lp: bigint;
  public fee: bigint;
  public via_lp: Array<{ lp: TokenRow, amount: bigint }>;
  public via_v3: Array<{ pool: V3PoolRow, amount: bigint }>;

  constructor(_token: TokenRow) {
    this.token = _token;
    this.total = BigInt(0);
    this.direct = BigInt(0);
    this.lp = BigInt(0);
    this.fee = BigInt(0)
    this.via_lp = [];
    this.via_v3 = [];
  }

  addDirect(amount: bigint) {
    this.direct += amount;
    this.total += amount;
  }

  addViaLP(lp: TokenRow, amount: bigint) {
    this.via_lp.push({
      lp,
      amount
    })
    this.lp += amount;
    this.total += amount;
  }

  addViaV3Fees(pool: V3PoolRow, amount: bigint) {
    this.via_v3.push({
      pool,
      amount
    })
    this.fee += amount;
    this.total += amount;
  }

  truncateV3Fees() {
    const TRUNCATE_LEN = 30;
    if (this.via_v3.length <= TRUNCATE_LEN) return;

    this.via_v3.sort((a, b) => Number(b.amount - a.amount));
    this.via_v3 = this.via_v3.slice(0, TRUNCATE_LEN);
    this.total -= this.fee;
    this.fee = BigInt(0)

    for (const v3 of this.via_v3) {
      this.fee += v3.amount;
      this.total += v3.amount;
    }
  }
}
